import { Prisma } from '../generated/prisma/client';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AssetKind, DataSource } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser as JwtPayload } from '../auth/interfaces/authenticated-user.interface';
import {
  ALL_READINGS,
  LIVE_TABLE,
  PREDICTED_TABLE,
  insertReadings,
} from './reading-tables';
import { CreateReadingsDto, ReadingItemDto } from './dto/create-reading.dto';
import { LatestValuesService } from './latest-values.service';
import { TenancyService } from '../tenancy/tenancy.service';
import {
  BuildingAvailabilityQueryDto,
  DataRangeQueryDto,
  LatestValuesQueryDto,
  ReadingsQueryDto,
  SeriesQueryDto,
} from './dto/reading-query.dto';

/** Which table(s) a query reads: LiveData, PredictedData, or both. */
const tablesFor = (mode?: 'live' | 'predicted') =>
  mode === 'live'
    ? LIVE_TABLE
    : mode === 'predicted'
      ? PREDICTED_TABLE
      : ALL_READINGS;
const kindColumn = (mode?: 'live' | 'predicted') =>
  mode === 'live'
    ? Prisma.sql`'LIVE'::text`
    : mode === 'predicted'
      ? Prisma.sql`'PREDICTED'::text`
      : Prisma.sql`t."kind"`;
const qualityColumn = (mode?: 'live' | 'predicted') =>
  mode === 'predicted' ? Prisma.sql`NULL::text` : Prisma.sql`t."quality"`;

const MAX_QUERY_LIMIT = 50000;

/**
 * Reads and writes device / equipment values. Predicted values are in the
 * PredictedData table, live values in LiveData; every query here says which.
 */
@Injectable()
export class ReadingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly latestValues: LatestValuesService,
    private readonly tenancy: TenancyService,
  ) {}

  private async assertBuildingAccess(buildingId: string, user: JwtPayload) {
    // Organization, support-access lock and (for users) building assignment.
    await this.tenancy.assertBuilding(user, buildingId);
    const building = await this.prisma.building.findFirst({
      where: { id: buildingId, isActive: true },
      select: { id: true, name: true, organizationId: true, timezone: true },
    });

    if (!building) throw new NotFoundException('Building not found.');

    if (user.roleName !== 'SUPER_ADMIN') {
      if (
        !user.organizationId ||
        building.organizationId !== user.organizationId
      ) {
        throw new ForbiddenException(
          'You do not have access to this building.',
        );
      }
    }

    return building;
  }

  private async assertEntityInBuilding(
    entityType: AssetKind,
    entityId: string,
    buildingId: string,
  ) {
    const kind = String(entityType);
    if (kind === 'SENSOR' || kind === 'LIGHTING') {
      const rows: { id: string }[] =
        kind === 'SENSOR'
          ? await this.prisma.$queryRaw<{ id: string }[]>`
              SELECT s."id" FROM "Sensor" s JOIN "Room" r ON r."id" = s."roomId" JOIN "Floor" f ON f."id" = r."floorId"
              WHERE s."id" = ${entityId} AND f."buildingId" = ${buildingId}`
          : await this.prisma.$queryRaw<{ id: string }[]>`
              SELECT li."id" FROM "LightingInstallation" li JOIN "Room" r ON r."id" = li."roomId" JOIN "Floor" f ON f."id" = r."floorId"
              WHERE li."id" = ${entityId} AND f."buildingId" = ${buildingId}`;
      if (!rows.length)
        throw new BadRequestException(
          `${kind === 'SENSOR' ? 'Sensor' : 'Lighting'} ${entityId} does not belong to the selected building.`,
        );
      return;
    }
    if (entityType === AssetKind.DEVICE) {
      const device = await this.prisma.device.findFirst({
        where: {
          id: entityId,
          isActive: true,
          room: { floor: { buildingId, isActive: true } },
        },
        select: { id: true },
      });
      if (!device)
        throw new BadRequestException(
          `Device ${entityId} does not belong to the selected building or is inactive.`,
        );
    } else {
      const equipment = await this.prisma.equipment.findFirst({
        where: {
          id: entityId,
          isActive: true,
          room: { floor: { buildingId, isActive: true } },
        },
        select: { id: true },
      });
      if (!equipment)
        throw new BadRequestException(
          `Equipment ${entityId} does not belong to the selected building or is inactive.`,
        );
    }
  }

  private validateReadingEntity(reading: ReadingItemDto) {
    const hasDevice = Boolean(reading.deviceId);
    const hasEquipment = Boolean(reading.equipmentId);
    if (
      reading.entityType === AssetKind.DEVICE &&
      (!hasDevice || hasEquipment)
    ) {
      throw new BadRequestException(
        'DEVICE readings must include deviceId and must not include equipmentId.',
      );
    }
    if (
      reading.entityType === AssetKind.EQUIPMENT &&
      (!hasEquipment || hasDevice)
    ) {
      throw new BadRequestException(
        'EQUIPMENT readings must include equipmentId and must not include deviceId.',
      );
    }
    if (!Number.isFinite(reading.value))
      throw new BadRequestException('Reading value must be a finite number.');
    if (Number.isNaN(new Date(reading.recordedAt).getTime()))
      throw new BadRequestException('recordedAt must be a valid date.');
  }

  async ingest(
    dto: CreateReadingsDto,
    user: JwtPayload,
    sourceOverride?: DataSource,
  ) {
    await this.assertBuildingAccess(dto.buildingId, user);
    if (!dto.readings?.length)
      throw new BadRequestException('Provide at least one reading.');

    const entityChecks = new Map<string, Promise<void>>();
    for (const reading of dto.readings) {
      this.validateReadingEntity(reading);
      const entityId =
        reading.entityType === AssetKind.DEVICE
          ? reading.deviceId!
          : reading.equipmentId!;
      const key = `${reading.entityType}:${entityId}`;
      if (!entityChecks.has(key)) {
        entityChecks.set(
          key,
          this.assertEntityInBuilding(
            reading.entityType,
            entityId,
            dto.buildingId,
          ),
        );
      }
    }
    await Promise.all(entityChecks.values());

    const parameterIds = [
      ...new Set(dto.readings.map((reading) => reading.parameterId)),
    ];
    const activeParameters = await this.prisma.parameter.findMany({
      where: { id: { in: parameterIds }, isActive: true },
      select: { id: true },
    });
    const activeParameterIds = new Set(
      activeParameters.map((parameter) => parameter.id),
    );
    const missingParameterIds = parameterIds.filter(
      (id) => !activeParameterIds.has(id),
    );
    if (missingParameterIds.length) {
      throw new BadRequestException(
        `Unknown or inactive parameter IDs: ${missingParameterIds.join(', ')}`,
      );
    }

    const source = sourceOverride ?? dto.source ?? DataSource.API;
    const data = dto.readings.map((reading) => ({
      buildingId: dto.buildingId,
      entityType: reading.entityType,
      deviceId: reading.deviceId ?? null,
      equipmentId: reading.equipmentId ?? null,
      parameterId: reading.parameterId,
      recordedAt: new Date(reading.recordedAt),
      value: reading.value,
      quality: reading.quality ?? 'GOOD',
      source,
    }));
    const inserted = await insertReadings(
      this.prisma,
      data.map((row) => ({ ...row, source: String(source) })),
    );
    await this.latestValues.upsert(
      data.map((row) => ({ ...row, source: String(source) })),
    );
    return {
      buildingId: dto.buildingId,
      source,
      received: dto.readings.length,
      inserted,
      skippedAsDuplicates: dto.readings.length - inserted,
    };
  }

  async importCsv(buildingId: string, csv: string, user: JwtPayload) {
    const rows = this.parseCsv(csv);
    if (!rows.length)
      throw new BadRequestException('CSV contains no data rows.');
    const readings: ReadingItemDto[] = rows.map((row, index) => {
      const entityType = row.entityType?.trim().toUpperCase() as AssetKind;
      const value = Number(row.value);
      if (!Object.values(AssetKind).includes(entityType)) {
        throw new BadRequestException(
          `Invalid entityType on CSV line ${index + 2}. Use DEVICE or EQUIPMENT.`,
        );
      }
      if (!row.parameterId || !row.recordedAt || !Number.isFinite(value)) {
        throw new BadRequestException(
          `CSV line ${index + 2} requires parameterId, recordedAt, and a numeric value.`,
        );
      }
      return {
        entityType,
        deviceId: row.deviceId?.trim() || undefined,
        equipmentId: row.equipmentId?.trim() || undefined,
        parameterId: row.parameterId.trim(),
        recordedAt: row.recordedAt.trim(),
        value,
        quality: row.quality?.trim() || undefined,
      };
    });
    return this.ingest(
      { buildingId, source: DataSource.IMPORT, readings },
      user,
      DataSource.IMPORT,
    );
  }

  /**
   * First and last date with data in a building, and the years that have
   * data — for live and predicted separately. Date pickers use it to disable
   * days without data and to show only year tabs that exist.
   */
  async availability(query: BuildingAvailabilityQueryDto, user: JwtPayload) {
    await this.assertBuildingAccess(query.buildingId, user);
    const span = async (table: typeof LIVE_TABLE) => {
      const [row] = await this.prisma.$queryRaw<
        { first: Date | null; last: Date | null }[]
      >`
        SELECT MIN(t."recordedAt") AS first, MAX(t."recordedAt") AS last FROM ${table} t WHERE t."buildingId" = ${query.buildingId}`;
      if (!row?.first || !row?.last)
        return { from: null, to: null, years: [] as number[] };
      // One index lookup per year between the first and last year (no full scan).
      const years = await this.prisma.$queryRaw<{ year: number }[]>`
        SELECT y::int AS year FROM generate_series(${new Date(row.first).getUTCFullYear()}::int, ${new Date(row.last).getUTCFullYear()}::int) y
        WHERE EXISTS (SELECT 1 FROM ${table} t WHERE t."buildingId" = ${query.buildingId}
                        AND t."recordedAt" >= make_timestamp(y::int, 1, 1, 0, 0, 0) AND t."recordedAt" < make_timestamp(y::int + 1, 1, 1, 0, 0, 0))
        ORDER BY 1 DESC`;
      return {
        from: row.first,
        to: row.last,
        years: years.map((y) => Number(y.year)),
      };
    };
    const [live, predicted] = await Promise.all([
      span(LIVE_TABLE),
      span(PREDICTED_TABLE),
    ]);
    const dates = [live.from, live.to, predicted.from, predicted.to]
      .filter((d): d is Date => Boolean(d))
      .map((d) => new Date(d).getTime());
    return {
      buildingId: query.buildingId,
      from: dates.length ? new Date(Math.min(...dates)) : null,
      to: dates.length ? new Date(Math.max(...dates)) : null,
      years: [...new Set([...live.years, ...predicted.years])].sort(
        (a, b) => b - a,
      ),
      live,
      predicted,
    };
  }

  async history(query: ReadingsQueryDto, user: JwtPayload) {
    await this.assertBuildingAccess(query.buildingId, user);
    await this.assertEntityInBuilding(
      query.entityType,
      query.entityId,
      query.buildingId,
    );

    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    if (from && to && from > to)
      throw new BadRequestException(
        'from must be earlier than or equal to to.',
      );
    const limit = this.parseLimit(query.limit, 1000);

    const offset = query.offset ? Math.max(0, Number(query.offset) || 0) : 0;
    const order = query.order === 'desc' ? 'desc' : 'asc';
    const where = Prisma.sql`t."entityId" = ${query.entityId}
      ${query.parameterId ? Prisma.sql`AND t."parameterId" = ${query.parameterId}` : Prisma.empty}
      ${from ? Prisma.sql`AND t."recordedAt" >= ${from}` : Prisma.empty}
      ${to ? Prisma.sql`AND t."recordedAt" <= ${to}` : Prisma.empty}`;
    const table = tablesFor(query.mode);
    const [rows, total] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT t."id"::text AS id, t."entityType", t."deviceId", t."equipmentId", t."parameterId", t."recordedAt", t."value",
               ${qualityColumn(query.mode)} AS quality, t."source"::text AS source, ${kindColumn(query.mode)} AS kind,
               json_build_object('id', p."id", 'name', p."name", 'unit', p."unit") AS parameter
        FROM ${table} t JOIN "Parameter" p ON p."id" = t."parameterId"
        WHERE ${where}
        ORDER BY t."recordedAt" ${Prisma.raw(order === 'desc' ? 'DESC' : 'ASC')}
        LIMIT ${limit} OFFSET ${offset}`,
      offset || query.order
        ? this.prisma.$queryRaw<
            { n: number }[]
          >`SELECT COUNT(*)::int AS n FROM ${table} t WHERE ${where}`.then(
            (r) => r[0]?.n ?? 0,
          )
        : Promise.resolve(null),
    ]);
    const readings = rows;

    return {
      buildingId: query.buildingId,
      entityType: query.entityType,
      entityId: query.entityId,
      order,
      offset,
      total,
      count: readings.length,
      readings,
    };
  }

  /**
   * Data coverage for one device/equipment: first/last timestamp and count per
   * parameter, separately for live and predicted readings. Pages use it to list
   * the parameters an item really has and to open on a window that has data.
   */
  /**
   * Every parameter connected to an item, with where it comes from: Live data,
   * Baseline data, ECM / category data, or only mapped to the item (no data yet).
   */
  async variables(query: DataRangeQueryDto, user: JwtPayload) {
    await this.assertBuildingAccess(query.buildingId, user);
    await this.assertEntityInBuilding(query.entityType, query.entityId, query.buildingId);
    const id = query.entityId;
    const rows = await this.prisma.$queryRaw<{ id: string; name: string; unit: string | null; sources: string[] }[]>`
      SELECT p."id", p."name", p."unit", array_agg(DISTINCT x.src) AS sources
      FROM (
        SELECT DISTINCT "parameterId", 'LIVE' AS src FROM "LiveData" WHERE "entityId" = ${id}
        UNION SELECT DISTINCT "parameterId", 'BASELINE' FROM "PredictedData" WHERE "entityId" = ${id}
        UNION SELECT DISTINCT "parameterId", 'ECM' FROM "PredictedCategoryData" WHERE "entityId" = ${id}
        UNION SELECT DISTINCT "parameterId", 'MAPPED' FROM "AssetParameter"
          WHERE "deviceId" = ${id} OR "equipmentId" = ${id} OR "sensorId" = ${id} OR "lightingInstallationId" = ${id}
      ) x JOIN "Parameter" p ON p."id" = x."parameterId"
      GROUP BY 1, 2, 3 ORDER BY 2`;
    return rows.map((r) => ({ ...r, sources: [...(r.sources ?? [])] }));
  }

  async range(query: DataRangeQueryDto, user: JwtPayload) {
    await this.assertBuildingAccess(query.buildingId, user);
    await this.assertEntityInBuilding(
      query.entityType,
      query.entityId,
      query.buildingId,
    );

    const groups = await this.prisma.$queryRaw<
      {
        parameterId: string;
        kind: 'LIVE' | 'PREDICTED';
        min: Date | null;
        max: Date | null;
        count: number;
      }[]
    >`
      SELECT t."parameterId", t."kind", MIN(t."recordedAt") AS min, MAX(t."recordedAt") AS max, COUNT(*)::int AS count
      FROM ${ALL_READINGS} t WHERE t."entityId" = ${query.entityId}
      GROUP BY 1, 2`;

    const parameterIds = [
      ...new Set(groups.map((group) => group.parameterId as string)),
    ];
    const parameters: { id: string; name: string; unit: string | null }[] =
      parameterIds.length
        ? await this.prisma.parameter.findMany({
            where: { id: { in: parameterIds as string[] } },
            select: { id: true, name: true, unit: true },
          })
        : [];
    const byId = new Map(
      parameters.map((parameter) => [parameter.id, parameter]),
    );

    type Span = { from: Date | null; to: Date | null; count: number };
    const empty = (): Span => ({ from: null, to: null, count: 0 });
    const merge = (span: Span, group: (typeof groups)[number]) => {
      const min = group.min ? new Date(group.min) : null;
      const max = group.max ? new Date(group.max) : null;
      if (min && (!span.from || min < span.from)) span.from = min;
      if (max && (!span.to || max > span.to)) span.to = max;
      span.count += Number(group.count);
    };

    const totals = { live: empty(), predicted: empty() };
    const perParameter = new Map<string, { live: Span; predicted: Span }>();
    for (const group of groups) {
      const kind = group.kind === 'LIVE' ? 'live' : 'predicted';
      if (!perParameter.has(group.parameterId))
        perParameter.set(group.parameterId, {
          live: empty(),
          predicted: empty(),
        });
      merge(perParameter.get(group.parameterId)![kind], group);
      merge(totals[kind], group);
    }

    return {
      buildingId: query.buildingId,
      entityType: query.entityType,
      entityId: query.entityId,
      live: totals.live,
      predicted: totals.predicted,
      parameters: [...perParameter.entries()]
        .map(([id, spans]) => ({
          id,
          name: byId.get(id)?.name ?? id,
          unit: byId.get(id)?.unit ?? null,
          ...spans,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /**
   * Averages per time bucket, per parameter and LIVE / PREDICTED. Charts use
   * this instead of raw rows so a year of minute data stays a few hundred points.
   */
  async series(query: SeriesQueryDto, user: JwtPayload) {
    await this.assertBuildingAccess(query.buildingId, user);
    await this.assertEntityInBuilding(
      query.entityType,
      query.entityId,
      query.buildingId,
    );
    const from = new Date(query.from);
    const to = new Date(query.to);
    if (!(from < to))
      throw new BadRequestException('from must be earlier than to.');
    const seconds = Math.round(Number(query.bucketSeconds));
    if (!Number.isFinite(seconds) || seconds < 60 || seconds > 2_678_400)
      throw new BadRequestException(
        'bucketSeconds must be between 60 and 2678400.',
      );
    if ((to.getTime() - from.getTime()) / 1000 / seconds > 5000)
      throw new BadRequestException('Too many points: use a larger bucket.');

    const parameterIds = (query.parameterIds ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    const parameterFilter = parameterIds.length
      ? Prisma.sql`AND t."parameterId" IN (${Prisma.join(parameterIds)})`
      : Prisma.empty;

    const rows = await this.prisma.$queryRaw<
      {
        bucket: Date;
        parameterId: string;
        kind: string;
        avg: number;
        min: number;
        max: number;
        count: number;
      }[]
    >`
      SELECT to_timestamp(floor(extract(epoch FROM t."recordedAt") / ${seconds}) * ${seconds}) AT TIME ZONE 'UTC' AS bucket,
             t."parameterId" AS "parameterId",
             ${kindColumn(query.mode)} AS kind,
             AVG(t."value")::float AS avg, MIN(t."value")::float AS min, MAX(t."value")::float AS max, COUNT(*)::int AS count
      FROM ${tablesFor(query.mode)} t
      WHERE t."entityId" = ${query.entityId}
        AND t."recordedAt" >= ${from} AND t."recordedAt" < ${to}
        ${parameterFilter}
      GROUP BY 1, 2, 3
      ORDER BY 1`;

    return {
      buildingId: query.buildingId,
      entityType: query.entityType,
      entityId: query.entityId,
      bucketSeconds: seconds,
      from,
      to,
      points: rows.map((row) => ({
        ...row,
        bucket: new Date(row.bucket).toISOString(),
      })),
    };
  }

  async latest(query: LatestValuesQueryDto, user: JwtPayload) {
    await this.assertBuildingAccess(query.buildingId, user);
    if (query.entityId && !query.entityType)
      throw new BadRequestException(
        'entityType is required when entityId is provided.',
      );
    if (query.entityId && query.entityType)
      await this.assertEntityInBuilding(
        query.entityType,
        query.entityId,
        query.buildingId,
      );
    const limit = this.parseLimit(query.limit, 500);

    // Served from LatestValue (one row per item + parameter + kind), kept
    // current on every upload / ingest — no scan of the full tables.
    const rows = await this.prisma.latestValue.findMany({
      where: {
        buildingId: query.buildingId,
        ...(query.parameterId ? { parameterId: query.parameterId } : {}),
        ...(query.entityType ? { entityType: query.entityType } : {}),
        ...(query.entityId ? { entityId: query.entityId } : {}),
        ...(query.mode === 'live'
          ? { kind: 'LIVE' }
          : query.mode === 'predicted'
            ? { kind: 'PREDICTED' }
            : {}),
      },
      orderBy: [{ recordedAt: 'desc' }],
      take: limit,
      include: {
        parameter: { select: { id: true, name: true, unit: true } },
        device: { select: { id: true, tag: true, name: true } },
        equipment: { select: { id: true, tag: true, name: true } },
      },
    });
    const readings = rows.map((row: any) => ({
      ...row,
      id: row.id,
      kind: row.kind,
    }));
    return { buildingId: query.buildingId, count: readings.length, readings };
  }

  private parseLimit(value: string | undefined, fallback: number) {
    if (value === undefined) return fallback;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 1)
      throw new BadRequestException('limit must be a positive integer.');
    return Math.min(parsed, MAX_QUERY_LIMIT);
  }

  private parseCsv(csv: string): Record<string, string>[] {
    const lines = csv
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0);
    if (lines.length < 2) return [];
    const parseLine = (line: string) => {
      const values: string[] = [];
      let current = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '"' && inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else if (char === '"') inQuotes = !inQuotes;
        else if (char === ',' && !inQuotes) {
          values.push(current);
          current = '';
        } else current += char;
      }
      if (inQuotes)
        throw new BadRequestException('CSV contains an unclosed quoted field.');
      values.push(current);
      return values;
    };
    const headers = parseLine(lines[0]).map((header) => header.trim());
    const required = ['entityType', 'parameterId', 'recordedAt', 'value'];
    const missing = required.filter((header) => !headers.includes(header));
    if (missing.length)
      throw new BadRequestException(
        `CSV is missing required columns: ${missing.join(', ')}.`,
      );
    return lines.slice(1).map((line) => {
      const values = parseLine(line);
      return Object.fromEntries(
        headers.map((header, index) => [header, values[index] ?? '']),
      );
    });
  }
}
