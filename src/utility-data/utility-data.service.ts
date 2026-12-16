import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import {
  FieldSpec,
  TABLES,
  TableSpec,
  parseBool,
  parseDate,
  parseNumber,
  squash,
} from './utility-data.specs';

type Row = Record<string, unknown>;
type RowError = { row: number; field?: string; message: string };

/**
 * Utility data of a building: emission factors, tariffs, bills, calibration
 * results and benchmarks / targets. Read with data.read; written with
 * imports.execute (organization isolation through TenancyService).
 */
@Injectable()
export class UtilityDataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  private spec(type: string): TableSpec {
    const spec = TABLES[type];
    if (!spec)
      throw new NotFoundException(
        `Unknown table "${type}". Use one of: ${Object.keys(TABLES).join(', ')}.`,
      );
    return spec;
  }

  private model(spec: TableSpec) {
    return (this.prisma as any)[spec.model];
  }

  // ------------------------------------------------------------------ read

  async summary(user: AuthenticatedUser, buildingId: string) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);
    const building = await this.prisma.building.findUnique({
      where: { id: buildingId },
      select: {
        id: true,
        name: true,
        grossFloorArea: true,
        netFloorArea: true,
        tenantArea: true,
        landlordArea: true,
        timezone: true,
      },
    });
    const entries = await Promise.all(
      Object.entries(TABLES).map(async ([type, spec]) => {
        const rows = await this.model(spec).findMany({
          where: { buildingId },
          orderBy: spec.orderBy,
          ...(type === 'bills'
            ? { include: { device: { select: { id: true, tag: true } } } }
            : {}),
        });
        return [type, rows] as const;
      }),
    );
    const data = Object.fromEntries(entries);
    return {
      building,
      emissionFactors: data['emission-factors'],
      tariffs: data.tariffs,
      bills: data.bills,
      calibrations: data.calibrations,
      benchmarks: data.benchmarks,
    };
  }

  async list(user: AuthenticatedUser, type: string, buildingId: string) {
    const spec = this.spec(type);
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);
    return this.model(spec).findMany({
      where: { buildingId },
      orderBy: spec.orderBy,
    });
  }

  // ------------------------------------------------------------ validation

  /** Matches a CSV header / body key to a field of the table. */
  private fieldIndex(spec: TableSpec) {
    const index = new Map<string, string>();
    for (const [name, field] of Object.entries(spec.fields)) {
      index.set(squash(name), name);
      for (const alias of field.aliases ?? []) index.set(squash(alias), name);
    }
    // Bills: the meter can be given by tag.
    if (spec.model === 'utilityBill') {
      for (const alias of ['deviceTag', 'meter', 'meterTag', 'device'])
        index.set(squash(alias), 'deviceTag');
    }
    return index;
  }

  private convert(
    name: string,
    field: FieldSpec,
    raw: unknown,
    errors: RowError[],
    row: number,
  ): unknown {
    const empty =
      raw === undefined ||
      raw === null ||
      (typeof raw === 'string' && raw.trim() === '');
    if (empty) {
      if (field.required)
        errors.push({ row, field: name, message: `${name} is required.` });
      return undefined;
    }
    switch (field.type) {
      case 'string': {
        let text = String(raw).trim();
        if (field.code) text = text.toUpperCase().replace(/[\s-]+/g, '_');
        if (field.oneOf && !field.oneOf.includes(text)) {
          errors.push({
            row,
            field: name,
            message: `${name} must be one of ${field.oneOf.join(', ')} (got "${raw}").`,
          });
          return undefined;
        }
        return text;
      }
      case 'number':
      case 'int': {
        const value = parseNumber(raw, field.fraction);
        if (value === null) {
          errors.push({
            row,
            field: name,
            message: `${name} must be a number (got "${raw}").`,
          });
          return undefined;
        }
        if (field.type === 'int' && !Number.isInteger(value)) {
          errors.push({
            row,
            field: name,
            message: `${name} must be a whole number.`,
          });
          return undefined;
        }
        return value;
      }
      case 'date': {
        const value = parseDate(raw);
        if (!value)
          errors.push({
            row,
            field: name,
            message: `${name} is not a date (got "${raw}").`,
          });
        return value ?? undefined;
      }
      case 'bool': {
        const value = parseBool(raw);
        if (value === null)
          errors.push({
            row,
            field: name,
            message: `${name} must be yes or no (got "${raw}").`,
          });
        return value ?? undefined;
      }
      case 'json': {
        if (typeof raw === 'object') return raw;
        try {
          return JSON.parse(String(raw));
        } catch {
          errors.push({
            row,
            field: name,
            message: `${name} is not valid JSON.`,
          });
          return undefined;
        }
      }
    }
  }

  /**
   * Body / CSV row → Prisma data. `partial` (updates) skips required checks
   * and defaults for fields that were not sent.
   */
  private async clean(
    spec: TableSpec,
    input: Row,
    buildingId: string,
    row: number,
    errors: RowError[],
    partial = false,
    deviceIndex?: Map<string, string>,
  ) {
    const index = this.fieldIndex(spec);
    const given = new Map<string, unknown>();
    for (const [key, value] of Object.entries(input ?? {})) {
      const name = index.get(squash(key));
      if (name && !(given.has(name) && (value === '' || value === null)))
        given.set(name, value);
    }
    const data: Record<string, unknown> = {};
    for (const [name, field] of Object.entries(spec.fields)) {
      if (partial && !given.has(name)) continue;
      const value = this.convert(
        name,
        partial
          ? { ...field, required: field.required && given.has(name) }
          : field,
        given.get(name),
        errors,
        row,
      );
      if (value !== undefined) data[name] = value;
      else if (given.has(name) && partial && !field.required) data[name] = null;
      else if (!partial && field.default !== undefined)
        data[name] = field.default;
    }

    if (spec.model === 'utilityBill') {
      // A month ("Jan-26", "2026-01") as the start: the bill covers that month.
      if (data.periodStart && !data.periodEnd && !partial) {
        const start = data.periodStart as Date;
        data.periodEnd = new Date(
          Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1),
        );
      }
      if (given.has('deviceTag')) {
        const tag = String(given.get('deviceTag') ?? '').trim();
        if (!tag) data.deviceId = null;
        else {
          const map = deviceIndex ?? (await this.deviceIndex(buildingId));
          const id = map.get(tag.toLowerCase());
          if (!id)
            errors.push({
              row,
              field: 'deviceTag',
              message: `Meter "${tag}" was not found in this building.`,
            });
          else data.deviceId = id;
        }
      }
      if (data.status === 'MISSING') data.consumption = null;
      if (
        data.periodStart &&
        data.periodEnd &&
        (data.periodEnd as Date) <= (data.periodStart as Date)
      )
        errors.push({
          row,
          field: 'periodEnd',
          message: 'periodEnd must be after periodStart.',
        });
    }
    if (
      spec.model === 'calibrationResult' &&
      !partial &&
      data.passed === undefined
    ) {
      // Pass / fail from the statistics when not given.
      const { nmbe, cvrmse, nmbeLimit, cvrmseLimit } = data as Record<
        string,
        number | undefined
      >;
      if (
        nmbe !== undefined &&
        cvrmse !== undefined &&
        nmbeLimit !== undefined &&
        cvrmseLimit !== undefined
      )
        data.passed = Math.abs(nmbe) <= nmbeLimit && cvrmse <= cvrmseLimit;
    }
    return data;
  }

  private async deviceIndex(buildingId: string) {
    const devices = await this.prisma.device.findMany({
      where: { room: { floor: { buildingId } } },
      select: { id: true, tag: true },
    });
    return new Map(devices.map((d) => [d.tag.toLowerCase(), d.id]));
  }

  // ----------------------------------------------------------------- write

  async create(user: AuthenticatedUser, type: string, body: Row) {
    const spec = this.spec(type);
    const buildingId = String(body?.buildingId ?? '');
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    const building = await this.tenancy.assertBuilding(user, buildingId);
    const errors: RowError[] = [];
    const data = await this.clean(spec, body, buildingId, 1, errors);
    if (errors.length)
      throw new BadRequestException({
        message: errors.map((e) => e.message).join(' '),
        errors,
      });
    try {
      return await this.model(spec).create({
        data: { ...data, buildingId, organizationId: building.organizationId },
      });
    } catch (error: any) {
      if (error?.code === 'P2002')
        throw new BadRequestException(
          `This ${spec.label} already exists for the building.`,
        );
      throw error;
    }
  }

  private async findOwned(
    user: AuthenticatedUser,
    spec: TableSpec,
    id: string,
  ) {
    const record = await this.model(spec).findUnique({ where: { id } });
    if (!record) throw new NotFoundException(`${spec.label} not found.`);
    await this.tenancy.assertBuilding(user, record.buildingId);
    return record;
  }

  async update(user: AuthenticatedUser, type: string, id: string, body: Row) {
    const spec = this.spec(type);
    const record = await this.findOwned(user, spec, id);
    const errors: RowError[] = [];
    const data = await this.clean(
      spec,
      body,
      record.buildingId,
      1,
      errors,
      true,
    );
    if (errors.length)
      throw new BadRequestException({
        message: errors.map((e) => e.message).join(' '),
        errors,
      });
    return this.model(spec).update({ where: { id }, data });
  }

  async remove(user: AuthenticatedUser, type: string, id: string) {
    const spec = this.spec(type);
    await this.findOwned(user, spec, id);
    await this.model(spec).delete({ where: { id } });
    return { message: `${spec.label} deleted.` };
  }

  /**
   * CSV import. Every row is checked first; nothing is written when a row has
   * an error. Rows matching an existing record (same upsert key) update it.
   * mode REPLACE deletes the building's rows of this table first.
   */
  async import(
    user: AuthenticatedUser,
    type: string,
    body: {
      buildingId?: string;
      mode?: string;
      rows?: Row[];
      dryRun?: boolean;
    },
  ) {
    const spec = this.spec(type);
    const buildingId = String(body?.buildingId ?? '');
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    const rows = Array.isArray(body?.rows) ? body.rows : [];
    if (!rows.length) throw new BadRequestException('The file has no rows.');
    if (rows.length > 20_000)
      throw new BadRequestException('Import at most 20,000 rows at a time.');
    const mode = String(body?.mode ?? 'APPEND').toUpperCase();
    if (!['APPEND', 'REPLACE'].includes(mode))
      throw new BadRequestException('mode must be APPEND or REPLACE.');
    const building = await this.tenancy.assertBuilding(user, buildingId);

    const errors: RowError[] = [];
    const devices =
      spec.model === 'utilityBill'
        ? await this.deviceIndex(buildingId)
        : undefined;
    const cleaned: Record<string, unknown>[] = [];
    for (const [i, row] of rows.entries()) {
      const rowErrors: RowError[] = [];
      const data = await this.clean(
        spec,
        row,
        buildingId,
        i + 1,
        rowErrors,
        false,
        devices,
      );
      // Skip rows that are completely empty.
      if (
        rowErrors.length &&
        Object.values(row ?? {}).every((v) => String(v ?? '').trim() === '')
      )
        continue;
      errors.push(...rowErrors);
      cleaned.push(data);
    }
    if (errors.length)
      return {
        written: false,
        created: 0,
        updated: 0,
        errors: errors.slice(0, 200),
        errorCount: errors.length,
      };
    if (body?.dryRun)
      return {
        written: false,
        created: 0,
        updated: 0,
        errors: [],
        rows: cleaned.length,
      };

    let created = 0;
    let updated = 0;
    await this.prisma.$transaction(
      async (tx) => {
        const model = (tx as any)[spec.model];
        if (mode === 'REPLACE')
          await model.deleteMany({ where: { buildingId } });
        for (const data of cleaned) {
          const key = spec.upsertKey ?? [];
          const where: Record<string, unknown> = { buildingId };
          key.forEach(
            (k) => (where[k] = data[k] ?? spec.fields[k]?.default ?? null),
          );
          const existing =
            mode === 'APPEND' && key.length
              ? await model.findFirst({ where, select: { id: true } })
              : null;
          if (existing) {
            await model.update({ where: { id: existing.id }, data });
            updated++;
          } else {
            await model.create({
              data: {
                ...data,
                buildingId,
                organizationId: building.organizationId,
              },
            });
            created++;
          }
        }
      },
      { timeout: 120_000 },
    );
    return { written: true, created, updated, errors: [] };
  }

  /** Tenant / landlord areas of the building. */
  async updateAreas(
    user: AuthenticatedUser,
    buildingId: string,
    body: { tenantArea?: unknown; landlordArea?: unknown },
  ) {
    await this.tenancy.assertBuilding(user, buildingId);
    const data: Record<string, number | null> = {};
    for (const key of ['tenantArea', 'landlordArea'] as const) {
      if (!(key in (body ?? {}))) continue;
      const raw = body[key];
      if (raw === null || raw === '') data[key] = null;
      else {
        const value = parseNumber(raw);
        if (value === null || value < 0)
          throw new BadRequestException(`${key} must be a positive number.`);
        data[key] = value;
      }
    }
    return this.prisma.building.update({
      where: { id: buildingId },
      data,
      select: {
        id: true,
        grossFloorArea: true,
        tenantArea: true,
        landlordArea: true,
      },
    });
  }
}
