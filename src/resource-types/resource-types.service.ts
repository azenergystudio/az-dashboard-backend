import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ENERGY_PARAMETER_FILTER } from '../analytics/energy.service';
import { ResourceDef, resourceFilter, unitMap } from './resource-type.util';

export type SaveResourceTypeInput = {
  name?: string;
  key?: string;
  unit?: string;
  keyword?: string;
  units?: Record<string, number> | string;
  aggregation?: string;
  description?: string | null;
  icon?: string;
  sortOrder?: number;
  isActive?: boolean;
  /** 'main' = its own page in the sidebar; 'energy' = a sub page under Energy. */
  placement?: string;
  /** Show a card for it on the Dashboard. */
  showOnDashboard?: boolean;
};

export type ResourceRow = ResourceDef & {
  id: string;
  description: string | null;
  icon: string;
  sortOrder: number;
  isActive: boolean;
  isBuiltIn: boolean;
  placement: string;
  showOnDashboard: boolean;
};

const ICONS = ['Gauge', 'Droplets', 'Trash2', 'Wind', 'Flame', 'Leaf', 'Thermometer', 'Sun', 'Recycle', 'Factory', 'Waves', 'Zap', 'CloudSun', 'Fuel'];

const slug = (s: string) =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

/** "L=0.001, m3=1" or { L: 0.001 } → { l: 0.001, m3: 1 }. */
function parseUnits(input: SaveResourceTypeInput['units'], displayUnit: string) {
  let obj: Record<string, unknown> = {};
  if (typeof input === 'string') {
    for (const part of input.split(/[,;\n]+/)) {
      const [u, f] = part.split(/[=:]/).map((x) => x?.trim());
      if (u) obj[u] = f === undefined || f === '' ? 1 : Number(f);
    }
  } else if (input && typeof input === 'object') obj = input;
  const map = unitMap(obj);
  // The display unit itself always counts 1:1.
  if (displayUnit && map[displayUnit.trim().toLowerCase()] === undefined) map[displayUnit.trim().toLowerCase()] = 1;
  if (!Object.keys(map).length) throw new BadRequestException('Give at least one unit, e.g. "kg" or "L=0.001, m3=1".');
  return map;
}

/** Keys that already have their own page in the app (or are reserved). */
const RESERVED = new Set(['energy', 'carbon', 'electricity', 'alerts', 'dashboard']);

@Injectable()
export class ResourceTypesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  // Raw SQL on purpose: works whether or not the Prisma client was regenerated.
  list(includeInactive = false): Promise<ResourceRow[]> {
    return this.prisma.$queryRaw<ResourceRow[]>`
      SELECT * FROM "ResourceType" WHERE ${includeInactive} OR "isActive" = true ORDER BY "sortOrder", "name"`;
  }

  private async byKey(key: string) {
    const [row] = await this.prisma.$queryRaw<ResourceRow[]>`SELECT * FROM "ResourceType" WHERE "key" = ${key}`;
    return row ?? null;
  }

  private async byId(id: string) {
    const [row] = await this.prisma.$queryRaw<ResourceRow[]>`SELECT * FROM "ResourceType" WHERE "id" = ${id}`;
    return row ?? null;
  }

  async create(input: SaveResourceTypeInput) {
    const name = (input.name ?? '').trim();
    if (name.length < 2 || name.length > 40) throw new BadRequestException('Name must be 2–40 characters.');
    const key = slug(input.key || name);
    if (!key) throw new BadRequestException('The name needs at least one letter or digit.');
    if (RESERVED.has(key)) throw new BadRequestException(`"${name}" already has its own page.`);
    if (await this.byKey(key)) throw new ConflictException(`A resource called "${name}" already exists.`);
    const unit = (input.unit ?? '').trim();
    if (!unit || unit.length > 20) throw new BadRequestException('Give the display unit, e.g. kg, m³ or ppm.');
    const keyword = (input.keyword || name).trim();
    if (keyword.length < 2 || keyword.length > 40) throw new BadRequestException('The keyword must be 2–40 characters.');
    const [{ n }] = await this.prisma.$queryRaw<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM "ResourceType"`;
    const id = `rt_${randomUUID().replace(/-/g, '')}`;
    const units = JSON.stringify(parseUnits(input.units ?? unit, unit));
    const aggregation = input.aggregation === 'AVG' ? 'AVG' : 'SUM';
    const icon = ICONS.includes(input.icon ?? '') ? input.icon! : 'Gauge';
    const sortOrder = Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 40 + n * 10;
    const placement = input.placement === 'energy' ? 'energy' : 'main';
    const showOnDashboard = input.showOnDashboard !== false;
    await this.prisma.$executeRaw`
      INSERT INTO "ResourceType" ("id","key","name","unit","keyword","units","aggregation","description","icon","sortOrder","placement","showOnDashboard","isActive","updatedAt")
      VALUES (${id}, ${key}, ${name}, ${unit}, ${keyword}, ${units}::jsonb, ${aggregation}, ${input.description?.trim() || null}, ${icon}, ${sortOrder},
              ${placement}, ${showOnDashboard}, ${input.isActive !== false}, NOW())`;
    return this.byId(id);
  }

  async update(id: string, input: SaveResourceTypeInput) {
    const current = await this.byId(id);
    if (!current) throw new NotFoundException('Resource not found.');
    const data: Record<string, unknown> = {};
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (name.length < 2 || name.length > 40) throw new BadRequestException('Name must be 2–40 characters.');
      data.name = name;
    }
    const unit = input.unit !== undefined ? input.unit.trim() : current.unit;
    if (input.unit !== undefined) {
      if (!unit || unit.length > 20) throw new BadRequestException('Give the display unit.');
      data.unit = unit;
    }
    if (input.keyword !== undefined) {
      const keyword = input.keyword.trim();
      if (keyword.length < 2 || keyword.length > 40) throw new BadRequestException('The keyword must be 2–40 characters.');
      data.keyword = keyword;
    }
    if (input.units !== undefined) data.units = JSON.stringify(parseUnits(input.units, unit));
    if (input.aggregation !== undefined) data.aggregation = input.aggregation === 'AVG' ? 'AVG' : 'SUM';
    if (input.description !== undefined) data.description = input.description?.trim() || null;
    if (input.icon !== undefined && ICONS.includes(input.icon)) data.icon = input.icon;
    if (input.sortOrder !== undefined && Number.isFinite(input.sortOrder)) data.sortOrder = Number(input.sortOrder);
    if (input.isActive !== undefined) data.isActive = Boolean(input.isActive);
    if (input.placement !== undefined) data.placement = input.placement === 'energy' ? 'energy' : 'main';
    if (input.showOnDashboard !== undefined) data.showOnDashboard = Boolean(input.showOnDashboard);
    const sets = Object.entries(data).map(([k, v]) =>
      k === 'units' ? Prisma.sql`${Prisma.raw(`"${k}"`)} = ${v}::jsonb` : Prisma.sql`${Prisma.raw(`"${k}"`)} = ${v}`,
    );
    if (sets.length)
      await this.prisma.$executeRaw`UPDATE "ResourceType" SET ${Prisma.join(sets, ', ')}, "updatedAt" = NOW() WHERE "id" = ${id}`;
    return this.byId(id);
  }

  async remove(id: string) {
    const current = await this.byId(id);
    if (!current) throw new NotFoundException('Resource not found.');
    if (current.isBuiltIn) throw new BadRequestException(`${current.name} is built in; switch it off instead.`);
    await this.prisma.$executeRaw`DELETE FROM "ResourceType" WHERE "id" = ${id}`;
    return { deleted: true };
  }

  /** Which resource types have data (any device / equipment parameter) in a building. */
  async presence(user: AuthenticatedUser, buildingId: string) {
    await this.tenancy.assertBuilding(user, buildingId);
    const types = await this.list();
    const out: Record<string, boolean> = {};
    for (const t of types) {
      const [row] = await this.prisma.$queryRaw<{ n: number }[]>`
        SELECT COUNT(*)::int AS n FROM "AssetParameter" ap JOIN "Parameter" p ON p."id" = ap."parameterId"
        LEFT JOIN "Device" d ON d."id" = ap."deviceId" LEFT JOIN "Equipment" e ON e."id" = ap."equipmentId"
        LEFT JOIN "Room" r ON r."id" = COALESCE(d."roomId", e."roomId") LEFT JOIN "Floor" f ON f."id" = r."floorId"
        WHERE f."buildingId" = ${buildingId} AND ${resourceFilter(t)}`;
      out[t.key] = (row?.n ?? 0) > 0;
    }
    return out;
  }

  /**
   * Days that have data, in the building's time zone, for one part of the app:
   *   scope=energy           energy model results + energy meters
   *   scope=resource&key=…   parameters of that resource type
   *   scope=entity&entityId  one device / equipment (live, Baseline and ECMs)
   *   scope=building         any value
   */
  async days(
    user: AuthenticatedUser,
    q: { buildingId?: string; scope?: string; key?: string; entityId?: string; source?: string },
  ) {
    const buildingId = q.buildingId ?? '';
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);
    const building = await this.prisma.building.findUniqueOrThrow({ where: { id: buildingId }, select: { timezone: true } });
    const tz = building.timezone || 'Asia/Dubai';
    const scope = q.scope ?? 'building';
    const live = q.source !== 'model';
    const model = q.source !== 'live';
    const parts: Prisma.Sql[] = [];
    const day = (col: string) => Prisma.sql`(${Prisma.raw(col)} AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::date`;

    const assetTables = (where: Prisma.Sql, joinParam: boolean) => {
      const join = joinParam ? Prisma.sql`JOIN "Parameter" p ON p."id" = t."parameterId"` : Prisma.empty;
      if (model) {
        parts.push(Prisma.sql`SELECT DISTINCT ${day('t."recordedAt"')} AS d FROM "PredictedData" t ${join} WHERE t."buildingId" = ${buildingId} AND ${where}`);
        parts.push(Prisma.sql`SELECT DISTINCT ${day('t."recordedAt"')} AS d FROM "PredictedCategoryData" t ${join} WHERE t."buildingId" = ${buildingId} AND ${where}`);
      }
      if (live) parts.push(Prisma.sql`SELECT DISTINCT ${day('t."recordedAt"')} AS d FROM "LiveData" t ${join} WHERE t."buildingId" = ${buildingId} AND ${where}`);
    };

    if (scope === 'energy') {
      if (model)
        parts.push(Prisma.sql`SELECT DISTINCT ${day('r."recordedAt"')} AS d FROM "EnergyScenarioResult" r JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
          WHERE s."buildingId" = ${buildingId} AND s."isActive" = true`);
      assetTables(Prisma.raw(`(${ENERGY_PARAMETER_FILTER})`), true);
    } else if (scope === 'resource') {
      const type = await this.byKey(q.key ?? '');
      if (!type) throw new BadRequestException('Unknown resource.');
      assetTables(resourceFilter(type), true);
    } else if (scope === 'weather') {
      parts.push(Prisma.sql`SELECT DISTINCT ${day('w."recordedAt"')} AS d FROM "WeatherReading" w
        JOIN "WeatherStation" s ON s."id" = w."weatherStationId"
        WHERE s."isActive" = true AND (s."buildingId" = ${buildingId}
          OR (s."buildingId" IS NULL AND s."organizationId" = (SELECT b."organizationId" FROM "Building" b WHERE b."id" = ${buildingId})))`);
    } else if (scope === 'entity') {
      if (!q.entityId) throw new BadRequestException('entityId is required.');
      assetTables(Prisma.sql`t."entityId" = ${q.entityId}`, false);
    } else {
      assetTables(Prisma.sql`TRUE`, false);
    }
    if (!parts.length) return { timezone: tz, days: [], first: null, last: null, years: [] };
    // As text, so the server's own time zone can't shift a day.
    const rows = await this.prisma.$queryRaw<{ d: string }[]>`
      SELECT to_char(d, 'YYYY-MM-DD') AS d FROM (SELECT DISTINCT d FROM (${Prisma.join(parts, ' UNION ')}) x WHERE d IS NOT NULL) y ORDER BY 1`;
    const days = rows.map((r) => r.d);
    return {
      timezone: tz,
      days,
      first: days[0] ?? null,
      last: days[days.length - 1] ?? null,
      years: [...new Set(days.map((d) => Number(d.slice(0, 4))))],
    };
  }
}
