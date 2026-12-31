import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

/**
 * Creates and fills a DEDICATED PostgreSQL database for one organization.
 *
 * Flow used by the super admin:
 *   1. Create the organization with databaseMode = DEDICATED
 *      -> `provision()` creates the database, applies every Prisma migration and
 *         copies reference data (roles, permissions, catalogs) + the organization.
 *   2. Build the client's buildings / floors / rooms / devices / data in the
 *      platform as usual (it stays isolated by organizationId).
 *   3. Click "Sync data" -> `syncOrganization()` upserts everything that belongs
 *      to the organization into its dedicated database.
 *   4. Deploy the dashboard on the client's server with DATABASE_URL pointing at
 *      that database. Nothing else in the code changes.
 *
 * Connection: PROVISION_DATABASE_URL (a role allowed to CREATE DATABASE) or,
 * when not set, DATABASE_URL. The new database is created on the same server;
 * set DEDICATED_DATABASE_URL_TEMPLATE (e.g. postgresql://u:p@host:5432/{db}?schema=public)
 * to create it on another server.
 */
@Injectable()
export class DatabaseProvisioningService {
  private readonly logger = new Logger(DatabaseProvisioningService.name);

  constructor(private readonly config: ConfigService) {}

  // ------------------------------------------------------------ connections

  private adminUrl() {
    return (
      this.config.get<string>('PROVISION_DATABASE_URL') ??
      this.config.getOrThrow<string>('DATABASE_URL')
    );
  }

  /** Connection string of the dedicated database. */
  targetUrl(databaseName: string) {
    const template = this.config.get<string>('DEDICATED_DATABASE_URL_TEMPLATE');
    if (template) return template.replace('{db}', databaseName);
    const url = new URL(this.adminUrl());
    url.pathname = `/${databaseName}`;
    return url.toString();
  }

  /** Same server, maintenance database, used to run CREATE DATABASE. */
  private maintenanceUrl(databaseName: string) {
    const url = new URL(this.targetUrl(databaseName));
    url.pathname = '/postgres';
    url.searchParams.delete('schema');
    return url.toString();
  }

  private sourceUrl() {
    const url = new URL(this.config.getOrThrow<string>('DATABASE_URL'));
    url.searchParams.delete('schema');
    return url.toString();
  }

  private stripSchemaParam(connectionString: string) {
    const url = new URL(connectionString);
    url.searchParams.delete('schema');
    return url.toString();
  }

  private assertName(databaseName: string) {
    if (!/^[a-z][a-z0-9_]{2,62}$/.test(databaseName)) {
      throw new Error('Invalid database name.');
    }
  }

  // -------------------------------------------------------------- provision

  async provision(
    databaseName: string,
    organizationId: string,
    copySuperAdmins = true,
  ) {
    this.assertName(databaseName);

    const created = await this.createDatabaseIfMissing(databaseName);
    const target = new Client({
      connectionString: this.stripSchemaParam(this.targetUrl(databaseName)),
    });
    const source = new Client({ connectionString: this.sourceUrl() });
    await target.connect();
    await source.connect();

    try {
      const migrations = await this.applyMigrations(target);
      const reference = await this.copyTables(
        source,
        target,
        this.referenceTables(),
        organizationId,
      );
      const organization = await this.copyTables(
        source,
        target,
        [{ table: 'Organization', where: '"id" = $1' }],
        organizationId,
      );
      const admins: Record<string, number> = copySuperAdmins
        ? await this.copyTables(
            source,
            target,
            this.superAdminTables(),
            organizationId,
          )
        : {};

      return {
        databaseName,
        created,
        migrationsApplied: migrations,
        copied: {
          ...reference,
          ...organization,
          ...(copySuperAdmins ? { superAdmins: admins.User ?? 0 } : {}),
        },
        superAdminsCopied: copySuperAdmins,
        connectionHint: this.targetUrl(databaseName).replace(
          /\/\/([^:]+):[^@]+@/,
          '//$1:****@',
        ),
      };
    } finally {
      await target.end().catch(() => undefined);
      await source.end().catch(() => undefined);
    }
  }

  async syncOrganization(
    databaseName: string,
    organizationId: string,
    copySuperAdmins = true,
  ) {
    this.assertName(databaseName);
    const target = new Client({
      connectionString: this.stripSchemaParam(this.targetUrl(databaseName)),
    });
    const source = new Client({ connectionString: this.sourceUrl() });
    await target.connect();
    await source.connect();

    try {
      // Newer migrations may exist since provisioning.
      const migrations = await this.applyMigrations(target);
      const copied = await this.copyTables(
        source,
        target,
        [
          ...this.referenceTables(),
          ...this.organizationTables(),
          ...(copySuperAdmins ? this.superAdminTables() : []),
        ],
        organizationId,
      );
      return {
        databaseName,
        migrationsApplied: migrations,
        copied,
        syncedAt: new Date().toISOString(),
      };
    } finally {
      await target.end().catch(() => undefined);
      await source.end().catch(() => undefined);
    }
  }

  private async createDatabaseIfMissing(databaseName: string) {
    const admin = new Client({
      connectionString: this.maintenanceUrl(databaseName),
    });
    await admin.connect();
    try {
      const exists = await admin.query(
        'SELECT 1 FROM pg_database WHERE datname = $1',
        [databaseName],
      );
      if (exists.rowCount) return false;
      // Identifier validated by assertName(); CREATE DATABASE cannot be parameterised.
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      this.logger.log(`Created database ${databaseName}`);
      return true;
    } finally {
      await admin.end().catch(() => undefined);
    }
  }

  /**
   * Applies prisma/migrations/* in order and records them in _prisma_migrations
   * exactly like `prisma migrate deploy`, so future deploys keep working.
   */
  private async applyMigrations(client: Client) {
    const directory = join(process.cwd(), 'prisma', 'migrations');
    if (!existsSync(directory))
      throw new Error(`Migrations folder not found at ${directory}`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
        "id" VARCHAR(36) PRIMARY KEY NOT NULL,
        "checksum" VARCHAR(64) NOT NULL,
        "finished_at" TIMESTAMPTZ,
        "migration_name" VARCHAR(255) NOT NULL,
        "logs" TEXT,
        "rolled_back_at" TIMESTAMPTZ,
        "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "applied_steps_count" INTEGER NOT NULL DEFAULT 0
      )`);

    const applied = new Set(
      (
        await client.query(
          'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL',
        )
      ).rows.map((row: { migration_name: string }) => row.migration_name),
    );

    const names = readdirSync(directory, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          existsSync(join(directory, entry.name, 'migration.sql')),
      )
      .map((entry) => entry.name)
      .sort();

    const appliedNow: string[] = [];
    for (const name of names) {
      if (applied.has(name)) continue;
      const sql = readFileSync(join(directory, name, 'migration.sql'), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, applied_steps_count)
           VALUES ($1, $2, now(), $3, 1)`,
          [randomUUID(), checksum, name],
        );
        await client.query('COMMIT');
        appliedNow.push(name);
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(
          `Migration ${name} failed: ${(error as Error).message}`,
        );
      }
    }
    return appliedNow;
  }

  // ------------------------------------------------------------------ copy

  /** Global catalogs every deployment needs. */
  private referenceTables(): CopySpec[] {
    return [
      { table: 'Role' },
      { table: 'Permission' },
      { table: 'RolePermission' },
      { table: 'DeviceType' },
      { table: 'EquipmentType' },
      { table: 'Parameter' },
      { table: 'ParameterTemplate' },
      { table: 'ParameterTemplateItem' },
      { table: 'Lighting' },
      { table: 'EnergyEndUse' },
      // Data pages (Water, Waste, CO2 …) and the organization's custom theme.
      { table: 'ResourceType' },
      {
        table: 'CustomTheme',
        where: `"id" = (SELECT split_part(split_part(COALESCE("theme", ''), ';', 1), 'custom:', 2) FROM "Organization" WHERE "id" = $1)`,
        nullify: ['createdById'],
      },
    ];
  }

  /**
   * Platform super admins (organizationId is NULL), with their hashed
   * passwords, so AZ Energy can sign in to the client's deployment.
   * Copied only when the organization's copySuperAdmins option is on.
   */
  private superAdminTables(): CopySpec[] {
    const superAdmins = `SELECT u."id" FROM "User" u JOIN "Role" r ON r."id" = u."roleId" WHERE r."name" = 'SUPER_ADMIN' AND u."organizationId" IS NULL`;
    return [
      { table: 'User', where: `"id" IN (${superAdmins})` },
      { table: 'UserPermission', where: `"userId" IN (${superAdmins})` },
    ];
  }

  /** Everything owned by one organization, parents before children. */
  private organizationTables(): CopySpec[] {
    const buildings = `SELECT "id" FROM "Building" WHERE "organizationId" = $1`;
    const floors = `SELECT "id" FROM "Floor" WHERE "buildingId" IN (${buildings})`;
    const rooms = `SELECT "id" FROM "Room" WHERE "floorId" IN (${floors})`;
    const devices = `SELECT "id" FROM "Device" WHERE "roomId" IN (${rooms})`;
    const equipment = `SELECT "id" FROM "Equipment" WHERE "roomId" IN (${rooms})`;
    const stations = `SELECT "id" FROM "WeatherStation" WHERE "organizationId" = $1`;
    const scenarios = `SELECT "id" FROM "EnergyScenario" WHERE "organizationId" = $1`;
    const sensors = `SELECT "id" FROM "Sensor" WHERE "roomId" IN (${rooms})`;
    const lights = `SELECT "id" FROM "LightingInstallation" WHERE "roomId" IN (${rooms})`;
    const users = `SELECT "id" FROM "User" WHERE "organizationId" = $1`;
    const batches = `SELECT "id" FROM "LiveImportBatch" WHERE "organizationId" = $1`;

    return [
      { table: 'Organization', where: `"id" = $1` },
      // Organization users. Platform super admins: see superAdminTables().
      { table: 'User', where: `"organizationId" = $1` },
      {
        table: 'UserPermission',
        where: `"userId" IN (SELECT "id" FROM "User" WHERE "organizationId" = $1)`,
      },
      { table: 'Building', where: `"organizationId" = $1` },
      { table: 'Floor', where: `"id" IN (${floors})` },
      { table: 'Room', where: `"id" IN (${rooms})` },
      { table: 'Device', where: `"id" IN (${devices})` },
      { table: 'Equipment', where: `"id" IN (${equipment})` },
      { table: 'EquipmentDevice', where: `"equipmentId" IN (${equipment})` },
      { table: 'DeviceRoomMapping', where: `"deviceId" IN (${devices})` },
      {
        table: 'EquipmentRoomMapping',
        where: `"equipmentId" IN (${equipment})`,
      },
      { table: 'LightingInstallation', where: `"roomId" IN (${rooms})` },
      { table: 'Sensor', where: `"roomId" IN (${rooms})` },
      { table: 'SensorRoomMapping', where: `"sensorId" IN (${sensors})` },
      { table: 'LightingRoomMapping', where: `"lightingInstallationId" IN (${lights})` },
      { table: 'UserBuilding', where: `"userId" IN (${users})`, key: ['userId', 'buildingId'], orderBy: '"userId", "buildingId"' },
      // Values of every item (devices, equipment, sensors, lighting) of the organization's buildings.
      { table: 'PredictedData', where: `"buildingId" IN (${buildings})`, orderBy: '"id"' },
      { table: 'LiveData', where: `"buildingId" IN (${buildings})`, orderBy: '"id"' },
      // Baseline / ECM categories and their values, schematics, alerts, attachments.
      { table: 'PredictedCategory', where: `"buildingId" IN (${buildings})` },
      { table: 'PredictedCategoryData', where: `"buildingId" IN (${buildings})`, orderBy: '"id"' },
      { table: 'PredictedDataset', where: `"organizationId" = $1`, nullify: ['createdById'] },
      { table: 'Schematic', where: `"buildingId" IN (${buildings})` },
      { table: 'AlertRule', where: `"buildingId" IN (${buildings})` },
      { table: 'AlertEvent', where: `"buildingId" IN (${buildings})` },
      { table: 'AssetAttachment', where: `"buildingId" IN (${buildings})` },
      // Bills, tariffs, emission factors, calibration and benchmarks.
      { table: 'EmissionFactor', where: `"organizationId" = $1` },
      { table: 'UtilityTariff', where: `"organizationId" = $1` },
      { table: 'UtilityBill', where: `"organizationId" = $1` },
      { table: 'CalibrationResult', where: `"organizationId" = $1` },
      { table: 'Benchmark', where: `"organizationId" = $1` },
      { table: 'IngestionKey', where: `"organizationId" = $1`, nullify: ['createdById'] },
      { table: 'LiveImportBatch', where: `"organizationId" = $1`, nullify: ['createdById', 'reviewedById'] },
      { table: 'LiveImportConflict', where: `"batchId" IN (${batches})` },
      { table: 'WeatherStation', where: `"organizationId" = $1` },
      {
        table: 'WeatherReading',
        where: `"weatherStationId" IN (${stations})`,
        orderBy: '"seqNo"',
      },
      { table: 'EnergyScenario', where: `"organizationId" = $1` },
      {
        table: 'EnergyScenarioResult',
        where: `"scenarioId" IN (${scenarios})`,
        orderBy: '"seqNo"',
      },
      {
        table: 'AssetParameter',
        where: `("deviceId" IN (${devices}) OR "equipmentId" IN (${equipment}))`,
      },
      {
        table: 'LatestValue',
        where: `("deviceId" IN (${devices}) OR "equipmentId" IN (${equipment}))`,
      },
    ];
  }

  private async copyTables(
    source: Client,
    target: Client,
    specs: CopySpec[],
    organizationId: string,
  ) {
    const counts: Record<string, number> = {};
    for (const spec of specs) {
      counts[spec.table] = await this.copyTable(
        source,
        target,
        spec,
        organizationId,
      );
    }
    // Rows were copied with their seqNo values: move database sequences past them
    // so new rows written in the client database do not collide.
    for (const [table, column] of [
      ['PredictedData', 'id'],
      ['LiveData', 'id'],
      ['AssetParameter', 'seqNo'],
      ['PredictedCategoryData', 'id'],
    ]) {
      if (!specs.some((spec) => spec.table === table)) continue;
      await target.query(
        `SELECT setval(pg_get_serial_sequence('"${table}"', '${column}'), COALESCE((SELECT MAX("${column}") FROM "${table}"), 0) + 1, false)`,
      );
    }
    return counts;
  }

  /** Upserts rows by primary key in batches. */
  private async copyTable(
    source: Client,
    target: Client,
    spec: CopySpec,
    organizationId: string,
  ) {
    const batchSize = 1000;
    const usesParam = Boolean(spec.where?.includes('$1'));
    let offset = 0;
    let total = 0;

    for (;;) {
      const sql =
        `SELECT * FROM "${spec.table}"` +
        (spec.where ? ` WHERE ${spec.where}` : '') +
        ` ORDER BY ${spec.orderBy ?? '"id"'} LIMIT ${batchSize} OFFSET ${offset}`;
      const { rows } = await source.query(
        sql,
        usesParam ? [organizationId] : [],
      );
      if (!rows.length) break;

      // Links to platform-only rows (e.g. the super admin who created a theme) are left empty.
      for (const row of rows as Record<string, unknown>[]) for (const column of spec.nullify ?? []) if (column in row) row[column] = null;
      const columns = Object.keys(rows[0]);
      const key = spec.key ?? ['id'];
      const quoted = columns.map((column) => `"${column}"`).join(', ');
      const updates = columns
        .filter((column) => !key.includes(column))
        .map((column) => `"${column}" = EXCLUDED."${column}"`)
        .join(', ');

      const values: unknown[] = [];
      const tuples = rows.map((row: Record<string, unknown>) => {
        const placeholders = columns.map((column) => {
          const value = row[column];
          // JSON columns: pg would turn JS arrays into Postgres arrays.
          values.push(
            value !== null &&
              typeof value === 'object' &&
              !(value instanceof Date) &&
              !Buffer.isBuffer(value)
              ? JSON.stringify(value)
              : value,
          );
          return `$${values.length}`;
        });
        return `(${placeholders.join(', ')})`;
      });

      await target.query(
        `INSERT INTO "${spec.table}" (${quoted}) VALUES ${tuples.join(', ')}
         ON CONFLICT (${key.map((k) => `"${k}"`).join(', ')}) DO ${updates ? `UPDATE SET ${updates}` : 'NOTHING'}`,
        values,
      );

      total += rows.length;
      if (rows.length < batchSize) break;
      offset += batchSize;
    }
    return total;
  }
}

type CopySpec = {
  table: string;
  where?: string;
  orderBy?: string;
  /** Primary key columns (default "id"). */
  key?: string[];
  /** Columns set to null in the copy (links to rows that stay on the platform). */
  nullify?: string[];
};
