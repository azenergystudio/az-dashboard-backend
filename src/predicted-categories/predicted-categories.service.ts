import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService, isSuperAdmin } from '../tenancy/tenancy.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ENERGY_PARAMETER_FILTER } from '../analytics/energy.service';
import { categoryCode } from './category.util';
import { ResourceDef, resourceFactor, resourceFilter } from '../resource-types/resource-type.util';
import { localOf, toUtc, validZone } from '../analytics/energy.service';
import { canImport, PermissionsList as PL } from '../auth/constants/permissions';

const BUCKETS = ['hour', 'day', 'week', 'month', 'year'] as const;
type Bucket = (typeof BUCKETS)[number];

/** Energy scenario of a category: its own rows, or (Baseline / Reference) the older rows by scenarioType. */
const SCENARIO_OF = (alias: string) => Prisma.raw(`(
  ${alias}."categoryId" = c."id"
  OR (${alias}."categoryId" IS NULL AND c."energyScenarioType" <> 'CATEGORY' AND ${alias}."scenarioType" = c."energyScenarioType")
)`);

@Injectable()
export class PredictedCategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly authorization: AuthorizationService,
  ) {}

  private async assertCanEdit(user: AuthenticatedUser) {
    if (isSuperAdmin(user)) return;
    const permissions = await this.authorization.getPermissions(user.id, user.roleId);
    if (!canImport(permissions, PL.CALIBRATED_DATA_CREATE, PL.CALIBRATED_DATA_UPDATE, PL.SMART_IMPORT_EXECUTE)) throw new BadRequestException('You do not have permission to change predicted data.');
  }

  /** Categories of a building with what each one holds. */
  async list(user: AuthenticatedUser, buildingId: string) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);
    const rows = await this.prisma.$queryRaw<
      { id: string; name: string; code: string; description: string | null; isBaseline: boolean; energyScenarioType: string; sortOrder: number; assetValues: number; energyValues: number; parameters: number }[]
    >`
      SELECT c."id", c."name", c."code", c."description", c."isBaseline", c."energyScenarioType", c."sortOrder",
             (CASE WHEN c."isBaseline" THEN (SELECT COUNT(*) FROM (SELECT 1 FROM "PredictedData" d WHERE d."buildingId" = c."buildingId" LIMIT 1) x)
                   ELSE (SELECT COUNT(*) FROM "PredictedCategoryData" d WHERE d."categoryId" = c."id") END)::int AS "assetValues",
             (SELECT COUNT(*) FROM (SELECT 1 FROM "EnergyScenario" s JOIN "EnergyScenarioResult" r ON r."scenarioId" = s."id"
               WHERE s."buildingId" = c."buildingId" AND ${SCENARIO_OF('s')} LIMIT 1) y)::int AS "energyValues",
             (CASE WHEN c."isBaseline" THEN 0 ELSE (SELECT COUNT(DISTINCT d."entityId" || d."parameterId") FROM "PredictedCategoryData" d WHERE d."categoryId" = c."id") END)::int AS "parameters"
      FROM "PredictedCategory" c
      WHERE c."buildingId" = ${buildingId}
      ORDER BY c."isBaseline" DESC, c."sortOrder", c."name"`;
    return rows.map((r) => ({ ...r, hasData: r.assetValues > 0 || r.energyValues > 0 }));
  }

  async update(user: AuthenticatedUser, id: string, dto: { name?: string; description?: string | null }) {
    await this.assertCanEdit(user);
    const category = await this.prisma.predictedCategory.findUnique({ where: { id } });
    if (!category) throw new NotFoundException('Category not found.');
    await this.tenancy.assertBuilding(user, category.buildingId);
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name || name.length > 60) throw new BadRequestException('Name must be 1–60 characters.');
      const code = category.isBaseline ? 'BASELINE' : categoryCode(name);
      if (!code) throw new BadRequestException('The name needs at least one letter or digit.');
      const clash = await this.prisma.predictedCategory.findUnique({ where: { buildingId_code: { buildingId: category.buildingId, code } } });
      if (clash && clash.id !== id) throw new ConflictException(`"${clash.name}" already exists for this building.`);
      data.name = name;
      data.code = code;
    }
    if (dto.description !== undefined) {
      const text = (dto.description ?? '').trim();
      if (text.length > 500) throw new BadRequestException('Description can be at most 500 characters.');
      data.description = text || null;
    }
    return this.prisma.predictedCategory.update({ where: { id }, data });
  }

  /** Deletes a category and all its values (never Baseline). */
  async remove(user: AuthenticatedUser, id: string) {
    await this.assertCanEdit(user);
    const category = await this.prisma.predictedCategory.findUnique({ where: { id } });
    if (!category) throw new NotFoundException('Category not found.');
    await this.tenancy.assertBuilding(user, category.buildingId);
    if (category.isBaseline) throw new BadRequestException('Baseline cannot be deleted. Replace its data from the upload page instead.');
    return this.prisma.$transaction(async (tx) => {
      const scenarios = await tx.energyScenario.findMany({
        where: {
          buildingId: category.buildingId,
          OR: [
            { categoryId: id },
            ...(category.energyScenarioType !== 'CATEGORY' ? [{ categoryId: null, scenarioType: category.energyScenarioType }] : []),
          ],
        },
        select: { id: true },
      });
      const energy = await tx.energyScenarioResult.deleteMany({ where: { scenarioId: { in: scenarios.map((s) => s.id) } } });
      await tx.energyScenario.deleteMany({ where: { id: { in: scenarios.map((s) => s.id) } } });
      const asset = await tx.predictedCategoryData.deleteMany({ where: { categoryId: id } });
      await tx.predictedCategory.delete({ where: { id } });
      return { deleted: true, values: asset.count + energy.count };
    }, { timeout: 300_000 });
  }

  private window(from?: string, to?: string) {
    const f = from ? new Date(from) : new Date(Date.now() - 365 * 86400000);
    const t = to ? new Date(to) : new Date();
    if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || t < f) throw new BadRequestException('Invalid from / to.');
    return { f, t };
  }

  private bucket(value?: string): Bucket {
    return (BUCKETS as readonly string[]).includes(value ?? '') ? (value as Bucket) : 'day';
  }

  /**
   * Values of the non-Baseline categories for one device / equipment item, per
   * parameter (only parameters that have data in that category).
   */
  async itemSeries(
    user: AuthenticatedUser,
    q: { buildingId: string; entityId: string; from?: string; to?: string; bucket?: string; parameterIds?: string },
  ) {
    if (!q.buildingId || !q.entityId) throw new BadRequestException('buildingId and entityId are required.');
    await this.tenancy.assertBuilding(user, q.buildingId);
    const { f, t } = this.window(q.from, q.to);
    const bucket = this.bucket(q.bucket);
    const params = (q.parameterIds ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const rows = await this.prisma.$queryRaw<{ categoryId: string; parameterId: string; t: Date; v: number }[]>`
      SELECT d."categoryId", d."parameterId", date_trunc(${bucket}::text, d."recordedAt") AS t, AVG(d."value")::float AS v
      FROM "PredictedCategoryData" d
      WHERE d."buildingId" = ${q.buildingId} AND d."entityId" = ${q.entityId}
        AND d."recordedAt" >= ${f} AND d."recordedAt" <= ${t}
        ${params.length ? Prisma.sql`AND d."parameterId" IN (${Prisma.join(params)})` : Prisma.empty}
      GROUP BY 1, 2, 3 ORDER BY 3`;
    const available = await this.prisma.$queryRaw<{ categoryId: string; parameterId: string; name: string; unit: string | null; first: Date; last: Date }[]>`
      SELECT d."categoryId", d."parameterId", p."name", p."unit", MIN(d."recordedAt") AS first, MAX(d."recordedAt") AS last
      FROM "PredictedCategoryData" d JOIN "Parameter" p ON p."id" = d."parameterId"
      WHERE d."buildingId" = ${q.buildingId} AND d."entityId" = ${q.entityId}
      GROUP BY 1, 2, 3, 4`;
    const categoryIds = [...new Set(available.map((a) => a.categoryId))];
    const categories = await this.prisma.predictedCategory.findMany({
      where: { id: { in: categoryIds } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, code: true, description: true },
    });
    const series = available.map((a) => ({
      categoryId: a.categoryId,
      parameterId: a.parameterId,
      parameter: a.name,
      unit: a.unit,
      first: a.first,
      last: a.last,
      points: rows.filter((r) => r.categoryId === a.categoryId && r.parameterId === a.parameterId).map((r) => ({ t: r.t, v: r.v })),
    }));
    return { bucket, categories, series };
  }

  /**
   * Building totals per category for a period: energy (end-use model, or meters
   * when a category has no end-use model), peak demand, water, end uses and a
   * series per bucket. Includes Baseline (and Reference) for side-by-side display.
   */
  async energy(user: AuthenticatedUser, q: { buildingId: string; from?: string; to?: string; bucket?: string }) {
    if (!q.buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, q.buildingId);
    const { f, t } = this.window(q.from, q.to);
    const bucket = this.bucket(q.bucket);
    // from / to are the building's local days (as on the energy pages); buckets are cut in local time.
    const zone = validZone((await this.prisma.building.findUnique({ where: { id: q.buildingId }, select: { timezone: true } }))?.timezone || 'Asia/Dubai');
    const F = toUtc(f, zone);
    const T = toUtc(t, zone);
    const cats = await this.prisma.predictedCategory.findMany({
      where: { buildingId: q.buildingId },
      orderBy: [{ isBaseline: 'desc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    });
    const energyFilter = Prisma.raw(ENERGY_PARAMETER_FILTER);
    const resourceTypes = await this.prisma.$queryRaw<ResourceDef[]>`SELECT * FROM "ResourceType" WHERE "isActive" = true`.catch(() => [] as ResourceDef[]);
    const out: Record<string, unknown>[] = [];
    type Row = { t: Date; kwh: number; peak: number };
    const raw: {
      c: (typeof cats)[number];
      endUseSeries: Row[];
      endUses: { name: string; kwh: number }[];
      meterSeries: Row[];
      waterSeries: { t: Date; m3: number }[];
      resources: Record<string, { total: number | null; series: { t: string; v: number }[] }>;
    }[] = [];
    for (const c of cats) {
      // End-use model (kW per hour = kWh).
      const endUseSeries = await this.prisma.$queryRaw<{ t: Date; kwh: number; peak: number }[]>`
        SELECT date_trunc(${bucket}::text, h.h) AS t, SUM(h.kw)::float AS kwh, MAX(h.kw)::float AS peak FROM (
          SELECT ${localOf(Prisma.sql`r."recordedAt"`, zone)} AS h, SUM(r."value") AS kw
          FROM "EnergyScenarioResult" r JOIN "EnergyScenario" s ON s."id" = r."scenarioId",
               (SELECT ${c.id}::text AS "id", ${c.energyScenarioType}::text AS "energyScenarioType") c
          WHERE s."buildingId" = ${q.buildingId} AND s."isActive" = true AND ${SCENARIO_OF('s')}
            AND r."periodType" = 'HOURLY' AND r."recordedAt" >= ${F} AND r."recordedAt" <= ${T}
          GROUP BY 1) h
        GROUP BY 1 ORDER BY 1`;
      const endUses = await this.prisma.$queryRaw<{ name: string; kwh: number }[]>`
        SELECT u."name", SUM(r."value")::float AS kwh
        FROM "EnergyScenarioResult" r JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
             JOIN "EnergyEndUse" u ON u."id" = r."endUseId",
             (SELECT ${c.id}::text AS "id", ${c.energyScenarioType}::text AS "energyScenarioType") c
        WHERE s."buildingId" = ${q.buildingId} AND s."isActive" = true AND ${SCENARIO_OF('s')}
          AND r."periodType" = 'HOURLY' AND r."recordedAt" >= ${F} AND r."recordedAt" <= ${T}
        GROUP BY 1 ORDER BY 2 DESC`;
      // Meters (electric power kW) and water from device / equipment values.
      // An ECM file usually holds only the meters it changes: every other meter keeps its Baseline values,
      // so ECM totals are comparable with Baseline.
      const table = c.isBaseline
        ? Prisma.raw('"PredictedData"')
        : Prisma.sql`(
            SELECT d."buildingId", d."entityId", d."deviceId", d."equipmentId", d."parameterId", d."recordedAt", d."value"
            FROM "PredictedCategoryData" d WHERE d."categoryId" = ${c.id}
            UNION ALL
            SELECT b."buildingId", b."entityId", b."deviceId", b."equipmentId", b."parameterId", b."recordedAt", b."value"
            FROM "PredictedData" b
            WHERE b."buildingId" = ${q.buildingId}
              AND EXISTS (SELECT 1 FROM "PredictedCategoryData" x WHERE x."categoryId" = ${c.id})
              AND NOT EXISTS (SELECT 1 FROM "PredictedCategoryData" x
                              WHERE x."categoryId" = ${c.id} AND x."entityId" = b."entityId" AND x."parameterId" = b."parameterId")
          )`;
      const catFilter = Prisma.empty;
      const meterSeries = await this.prisma.$queryRaw<{ t: Date; kwh: number; peak: number }[]>`
        SELECT date_trunc(${bucket}::text, x.h) AS t, SUM(x.kw)::float AS kwh, MAX(x.kw)::float AS peak FROM (
          SELECT hourly.h, SUM(hourly.v) AS kw FROM (
            SELECT date_trunc('hour', ${localOf(Prisma.sql`t."recordedAt"`, zone)}) AS h, t."entityId", t."parameterId", AVG(t."value") AS v
            FROM ${table} t
            JOIN "Parameter" p ON p."id" = t."parameterId"
            LEFT JOIN "AssetParameter" ap ON ap."parameterId" = t."parameterId"
                 AND ap."deviceId" IS NOT DISTINCT FROM t."deviceId" AND ap."equipmentId" IS NOT DISTINCT FROM t."equipmentId"
            WHERE t."buildingId" = ${q.buildingId} ${catFilter}
              AND (ap."isEnergyMeter" = true OR (${energyFilter}))
              AND t."recordedAt" >= ${F} AND t."recordedAt" <= ${T}
            GROUP BY 1, 2, 3) hourly
          GROUP BY 1) x
        GROUP BY 1 ORDER BY 1`;
      const waterSeries = await this.prisma.$queryRaw<{ t: Date; m3: number }[]>`
        SELECT date_trunc(${bucket}::text, ${localOf(Prisma.sql`t."recordedAt"`, zone)}) AS t,
               SUM(CASE WHEN p."unit" ILIKE 'm3' OR p."unit" ILIKE 'm³' THEN t."value" ELSE t."value" / 1000.0 END)::float AS m3
        FROM ${table} t JOIN "Parameter" p ON p."id" = t."parameterId"
        WHERE t."buildingId" = ${q.buildingId} ${catFilter}
          AND p."name" ~* 'water' AND (p."unit" ILIKE 'l' OR p."unit" ILIKE 'm3' OR p."unit" ILIKE 'm³')
          AND t."recordedAt" >= ${F} AND t."recordedAt" <= ${T}
        GROUP BY 1 ORDER BY 1`;
      // Every resource type (Water, Waste, CO2 …): total and series per bucket.
      const resources: Record<string, { total: number | null; series: { t: string; v: number }[] }> = {};
      for (const rt of resourceTypes) {
        const agg = rt.aggregation === 'AVG' ? Prisma.sql`AVG` : Prisma.sql`SUM`;
        const rows = await this.prisma.$queryRaw<{ t: Date; v: number }[]>`
          SELECT date_trunc(${bucket}::text, ${localOf(Prisma.sql`t."recordedAt"`, zone)}) AS t, ${agg}(t."value" * ${resourceFactor(rt)})::float AS v
          FROM ${table} t JOIN "Parameter" p ON p."id" = t."parameterId"
          WHERE t."buildingId" = ${q.buildingId} AND ${resourceFilter(rt)}
            AND t."recordedAt" >= ${F} AND t."recordedAt" <= ${T}
          GROUP BY 1 ORDER BY 1`;
        if (!rows.length) continue;
        const total =
          rt.aggregation === 'AVG' ? rows.reduce((a, r) => a + (r.v ?? 0), 0) / rows.length : rows.reduce((a, r) => a + (r.v ?? 0), 0);
        resources[rt.key] = { total, series: rows.map((r) => ({ t: new Date(r.t).toISOString(), v: r.v })) };
      }
      raw.push({ c, endUseSeries, endUses, meterSeries, waterSeries, resources });
    }
    // One basis for every category so totals compare like with like: the end-use model when every
    // category with data has one, otherwise the meters (a category without meters keeps its model).
    const withData = raw.filter((r) => r.endUseSeries.length || r.meterSeries.length);
    const modelBasis = withData.length > 0 && withData.filter((r) => r.c.energyScenarioType !== 'BASELINE').every((r) => r.endUseSeries.length > 0);
    for (const { c, endUseSeries, endUses, meterSeries, waterSeries, resources } of raw) {
      const sum = (rows: { kwh: number }[]) => rows.reduce((s, r) => s + (r.kwh ?? 0), 0);
      const max = (rows: { peak: number }[]) => rows.reduce((m, r) => Math.max(m, r.peak ?? 0), 0);
      const useModel = endUseSeries.length > 0 && (modelBasis || meterSeries.length === 0);
      const base = useModel ? endUseSeries : meterSeries;
      const waterM3 = waterSeries.reduce((s, r) => s + (r.m3 ?? 0), 0);
      out.push({
        id: c.id,
        name: c.name,
        code: c.code,
        description: c.description,
        isBaseline: c.isBaseline,
        isReference: c.energyScenarioType === 'BASELINE',
        source: useModel ? 'END_USE_MODEL' : meterSeries.length ? 'METERS' : 'NONE',
        energyKwh: base.length ? sum(base) : null,
        endUseKwh: useModel ? sum(endUseSeries) : null,
        meteredKwh: meterSeries.length ? sum(meterSeries) : null,
        peakKw: base.length ? max(base) : null,
        waterM3: waterSeries.length ? waterM3 : null,
        endUses,
        resources,
        series: [...new Set([...base.map((r) => +new Date(r.t)), ...waterSeries.map((r) => +new Date(r.t))])]
          .sort((a, b) => a - b)
          .map((ms) => ({
            t: new Date(ms).toISOString(),
            kwh: base.find((r) => +new Date(r.t) === ms)?.kwh ?? null,
            peakKw: base.find((r) => +new Date(r.t) === ms)?.peak ?? null,
            waterM3: waterSeries.find((r) => +new Date(r.t) === ms)?.m3 ?? null,
          })),
      });
    }
    return { bucket, from: f, to: t, categories: out };
  }
}
