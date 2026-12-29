import { BadRequestException, Injectable } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ReadingKind, tableFor } from '../readings/reading-tables';

export const ENERGY_PERIODS = [
  'today',
  '7days',
  'daily',
  'weekly',
  'monthly',
  'yearly',
  'cumulative',
  'custom',
] as const;
export type EnergyPeriod = (typeof ENERGY_PERIODS)[number];

/** "YYYY-MM-DD" → that day at 00:00 UTC (dates in this service are UTC days). */
const parseDay = (value?: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
};

// Live values are in the LiveData table, predicted values in PredictedData
// (see readings/reading-tables.ts). Re-exported for older imports.
export {
  LIVE_SOURCES,
  PREDICTED_SOURCES,
  isLiveSource,
} from '../readings/reading-tables';

/** Electricity / power parameters (kW) summed to estimate metered energy. */
export const ENERGY_PARAMETER_FILTER = `p."unit" ILIKE 'kw' AND p."name" ~* '(electric|power)'`;

type Bucket = 'hour' | 'day' | 'week' | 'month' | 'year';
const BUCKETS: Bucket[] = ['hour', 'day', 'week', 'month', 'year'];
const BUCKET_MS: Record<Bucket, number> = { hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000, year: 365 * 86_400_000 };
/**
 * Resolution for a range: one day → hours; up to a month → days; up to a
 * year → months; longer → years.
 */
const autoBucket = (days: number): Bucket => (days <= 1.01 ? 'hour' : days <= 31.5 ? 'day' : days <= 366.5 ? 'month' : 'year');

const round = (value: number | null | undefined, digits = 2) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? null
    : Number(value.toFixed(digits));

const pct = (from: number, to: number) =>
  from ? round(((from - to) / from) * 100, 1) : null;

/**
 * Energy figures computed from the predicted model results already stored per
 * building (EnergyScenario BASELINE / PROPOSED → EnergyScenarioResult, hourly kW)
 * plus weather readings. Hourly kW values are treated as kWh for that hour.
 *
 * Periods are anchored on the latest timestamp that has data (not "now"), so
 * historical or simulated datasets still show something meaningful.
 */
@Injectable()
export class EnergyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  private async building(user: AuthenticatedUser, buildingId: string) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);
    return this.prisma.building.findUniqueOrThrow({
      where: { id: buildingId },
      select: {
        id: true,
        name: true,
        grossFloorArea: true,
        netFloorArea: true,
        timezone: true,
      },
    });
  }

  private async dataRange(buildingId: string) {
    const [row] = await this.prisma.$queryRaw<
      { first: Date | null; last: Date | null }[]
    >`
      SELECT MIN(r."recordedAt") AS first, MAX(r."recordedAt") AS last
      FROM "EnergyScenarioResult" r
      JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
      WHERE s."buildingId" = ${buildingId} AND s."isActive" = true AND r."periodType" = 'HOURLY'`;
    return { first: row?.first ?? null, last: row?.last ?? null };
  }

  private window(
    period: EnergyPeriod,
    anchor: Date,
    first: Date,
    custom?: { from: Date; to: Date } | null,
  ): { from: Date; to: Date; bucket: Bucket } {
    if (custom) {
      // Chosen dates: the bucket follows the length of the range.
      const days = (custom.to.getTime() - custom.from.getTime()) / 86_400_000;
      return { from: custom.from, to: custom.to, bucket: autoBucket(days) };
    }
    const y = anchor.getUTCFullYear();
    const m = anchor.getUTCMonth();
    const d = anchor.getUTCDate();
    const end = new Date(anchor.getTime() + 1);
    switch (period) {
      case 'today':
        return {
          from: new Date(Date.UTC(y, m, d)),
          to: new Date(Date.UTC(y, m, d + 1)),
          bucket: 'hour',
        };
      case '7days':
        return {
          from: new Date(Date.UTC(y, m, d - 6)),
          to: new Date(Date.UTC(y, m, d + 1)),
          bucket: 'day',
        };
      case 'daily':
        return {
          from: new Date(Date.UTC(y, m, 1)),
          to: new Date(Date.UTC(y, m + 1, 1)),
          bucket: 'day',
        };
      case 'weekly':
        return {
          from: new Date(Date.UTC(y, m, d - 7 * 12)),
          to: end,
          bucket: 'week',
        };
      case 'monthly':
        return {
          from: new Date(Date.UTC(y, 0, 1)),
          to: new Date(Date.UTC(y + 1, 0, 1)),
          bucket: 'month',
        };
      case 'yearly':
        return {
          from: new Date(Date.UTC(first.getUTCFullYear(), 0, 1)),
          to: new Date(Date.UTC(y + 1, 0, 1)),
          bucket: 'year',
        };
      case 'custom':
      case 'cumulative': {
        const spanDays = (anchor.getTime() - first.getTime()) / 86_400_000;
        return { from: first, to: end, bucket: autoBucket(spanDays) };
      }
    }
  }

  private label(date: Date, bucket: Bucket) {
    const options: Intl.DateTimeFormatOptions =
      bucket === 'hour'
        ? { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' }
        : bucket === 'day'
          ? { day: 'numeric', month: 'short', timeZone: 'UTC' }
          : bucket === 'week'
            ? { day: 'numeric', month: 'short', timeZone: 'UTC' }
            : bucket === 'month'
              ? { month: 'short', year: '2-digit', timeZone: 'UTC' }
              : { year: 'numeric', timeZone: 'UTC' };
    const text = new Intl.DateTimeFormat('en-GB', options).format(date);
    // Weeks are labelled with their first day (Monday), without a "w/c" prefix.
    return text;
  }

  async summary(
    user: AuthenticatedUser,
    buildingId: string,
    periodInput?: string,
    fromInput?: string,
    toInput?: string,
    bucketInput?: string,
  ) {
    const customFrom = parseDay(fromInput);
    const customToDay = parseDay(toInput);
    // Chosen dates; "cumulative" with dates = a running total over those dates.
    const custom =
      (periodInput === 'custom' || periodInput === 'cumulative') && customFrom && customToDay && customToDay >= customFrom
        ? { from: customFrom, to: new Date(customToDay.getTime() + 86_400_000) }
        : null;
    const period = (
      ENERGY_PERIODS.includes(periodInput as EnergyPeriod) && (periodInput !== 'custom' || custom)
        ? periodInput
        : 'monthly'
    ) as EnergyPeriod;
    const building = await this.building(user, buildingId);
    const area = building.grossFloorArea ?? building.netFloorArea ?? null;
    const range = await this.dataRange(buildingId);
    const live = await this.liveStatus(buildingId);

    const base = {
      building,
      period,
      floorArea: area,
      dataRange: { from: range.first, to: range.last },
      live,
      calibrated: {
        available: false,
        reason:
          'No calibrated model results have been stored for this building yet.',
      },
    };

    if (!range.first || !range.last) {
      return {
        ...base,
        available: false,
        reason:
          'No predicted energy results (baseline / proposed) are stored for this building.',
        window: null,
        totals: null,
        annual: null,
        endUses: [],
        series: [],
        endUseSeries: [],
        peakDemandKw: null,
        years: [],
        weather: await this.weather(buildingId, null, null),
      };
    }

    // "Latest" means today in the building's time zone, not the last value
    // stored (models often run to the end of the year). Without data today,
    // the newest day before today is used and the reply says so.
    const timeZone = building.timezone || 'Asia/Dubai';
    let todayKey: string;
    try {
      todayKey = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch {
      todayKey = new Date().toISOString().slice(0, 10);
    }
    const todayEnd = new Date(parseDay(todayKey)!.getTime() + 86_400_000);
    let anchor = range.last;
    if (range.last >= todayEnd) {
      const [before] = await this.prisma.$queryRaw<{ last: Date | null }[]>`
        SELECT MAX(r."recordedAt") AS last
        FROM "EnergyScenarioResult" r JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
        WHERE s."buildingId" = ${buildingId} AND s."isActive" = true AND r."periodType" = 'HOURLY'
          AND r."recordedAt" < ${todayEnd}`;
      anchor = before?.last ?? range.first;
    }
    const anchorKey = anchor.toISOString().slice(0, 10);
    const latest = { today: todayKey, anchorDay: anchorKey, missingToday: anchorKey !== todayKey };

    const chosen = this.window(period, anchor, range.first, custom);
    const { from, to } = chosen;
    // "View as" hourly / daily / weekly / monthly / yearly, when it gives at most 10,000 points.
    const wanted = BUCKETS.includes(bucketInput as Bucket) ? (bucketInput as Bucket) : null;
    const bucket: Bucket =
      wanted && (to.getTime() - from.getTime()) / BUCKET_MS[wanted] <= 10_000 ? wanted : chosen.bucket;

    const grouped = await this.prisma.$queryRaw<
      { scenario: string; end_use: string; bucket: Date; kwh: number }[]
    >`
      SELECT s."scenarioType" AS scenario, u."name" AS end_use,
             date_trunc(${bucket}::text, r."recordedAt") AS bucket, SUM(r."value")::float AS kwh
      FROM "EnergyScenarioResult" r
      JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
      JOIN "EnergyEndUse" u ON u."id" = r."endUseId"
      WHERE s."buildingId" = ${buildingId} AND s."isActive" = true AND r."periodType" = 'HOURLY'
        AND r."recordedAt" >= ${from} AND r."recordedAt" < ${to}
      GROUP BY 1, 2, 3
      ORDER BY 3`;

    const peaks = await this.prisma.$queryRaw<
      { scenario: string; peak: number }[]
    >`
      SELECT scenario, MAX(total)::float AS peak FROM (
        SELECT s."scenarioType" AS scenario, r."recordedAt", SUM(r."value") AS total
        FROM "EnergyScenarioResult" r
        JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
        WHERE s."buildingId" = ${buildingId} AND s."isActive" = true AND r."periodType" = 'HOURLY'
          AND r."recordedAt" >= ${from} AND r."recordedAt" < ${to}
        GROUP BY 1, 2
      ) hourly GROUP BY scenario`;

    // Annual figures follow the year of the chosen period.
    const anchorYear = new Date(Math.max(from.getTime(), to.getTime() - 1)).getUTCFullYear();
    const annualRows = await this.prisma.$queryRaw<
      { scenario: string; kwh: number }[]
    >`
      SELECT s."scenarioType" AS scenario, SUM(r."value")::float AS kwh
      FROM "EnergyScenarioResult" r
      JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
      WHERE s."buildingId" = ${buildingId} AND s."isActive" = true AND r."periodType" = 'HOURLY'
        AND r."recordedAt" >= ${new Date(Date.UTC(anchorYear, 0, 1))} AND r."recordedAt" < ${new Date(Date.UTC(anchorYear + 1, 0, 1))}
      GROUP BY 1`;

    const yearRows = await this.prisma.$queryRaw<
      { year: number; scenario: string; kwh: number }[]
    >`
      SELECT EXTRACT(YEAR FROM r."recordedAt")::int AS year, s."scenarioType" AS scenario, SUM(r."value")::float AS kwh
      FROM "EnergyScenarioResult" r
      JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
      WHERE s."buildingId" = ${buildingId} AND s."isActive" = true AND r."periodType" = 'HOURLY'
      GROUP BY 1, 2 ORDER BY 1 DESC`;

    // ---- shape -----------------------------------------------------------
    const isBaseline = (s: string) => s.toUpperCase() === 'BASELINE';
    const bucketMap = new Map<
      string,
      { bucket: Date; baselineKwh: number; proposedKwh: number }
    >();
    const endUseMap = new Map<
      string,
      { name: string; baselineKwh: number; proposedKwh: number }
    >();
    const endUseSeries = new Map<
      string,
      Map<string, { baselineKwh: number; proposedKwh: number }>
    >();

    for (const row of grouped) {
      const key = new Date(row.bucket).toISOString();
      const point = bucketMap.get(key) ?? {
        bucket: new Date(row.bucket),
        baselineKwh: 0,
        proposedKwh: 0,
      };
      const use = endUseMap.get(row.end_use) ?? {
        name: row.end_use,
        baselineKwh: 0,
        proposedKwh: 0,
      };
      const perUse = endUseSeries.get(row.end_use) ?? new Map();
      const usePoint = perUse.get(key) ?? { baselineKwh: 0, proposedKwh: 0 };
      if (isBaseline(row.scenario)) {
        point.baselineKwh += row.kwh;
        use.baselineKwh += row.kwh;
        usePoint.baselineKwh += row.kwh;
      } else {
        point.proposedKwh += row.kwh;
        use.proposedKwh += row.kwh;
        usePoint.proposedKwh += row.kwh;
      }
      bucketMap.set(key, point);
      endUseMap.set(row.end_use, use);
      perUse.set(key, usePoint);
      endUseSeries.set(row.end_use, perUse);
    }

    // Live (Digital Twin) metered energy for the same window and buckets.
    const liveMap = live.available
      ? await this.meteredEnergy(buildingId, from, to, bucket, 'LIVE')
      : new Map<string, number>();
    for (const key of liveMap.keys()) {
      if (!bucketMap.has(key))
        bucketMap.set(key, {
          bucket: new Date(key),
          baselineKwh: 0,
          proposedKwh: 0,
        });
    }

    let liveAnnual: number | null = null;
    let livePeak: number | null = null;
    if (live.available) {
      const yearMap = await this.meteredEnergy(
        buildingId,
        new Date(Date.UTC(anchorYear, 0, 1)),
        new Date(Date.UTC(anchorYear + 1, 0, 1)),
        'year',
        'LIVE',
      );
      liveAnnual = yearMap.size
        ? round([...yearMap.values()].reduce((sum, value) => sum + value, 0))
        : null;
      const hourly = await this.meteredEnergy(
        buildingId,
        from,
        to,
        'hour',
        'LIVE',
      );
      livePeak = hourly.size ? round(Math.max(...hourly.values())) : null;
    }

    const points = [...bucketMap.values()].sort(
      (a, b) => a.bucket.getTime() - b.bucket.getTime(),
    );
    let runningBaseline = 0;
    let runningProposed = 0;
    let runningLive = 0;
    const series = points.map((point) => {
      runningBaseline += point.baselineKwh;
      runningProposed += point.proposedKwh;
      const liveValue = liveMap.get(point.bucket.toISOString());
      if (liveValue !== undefined) runningLive += liveValue;
      const cumulative = period === 'cumulative';
      return {
        bucket: point.bucket.toISOString(),
        label: this.label(point.bucket, bucket),
        baselineKwh: round(cumulative ? runningBaseline : point.baselineKwh),
        proposedKwh: round(cumulative ? runningProposed : point.proposedKwh),
        // Live = metered (Digital Twin). null where no live reading exists.
        currentKwh:
          liveValue === undefined
            ? null
            : round(cumulative ? runningLive : liveValue),
        calibratedKwh: null as number | null,
      };
    });

    const totalBaseline = points.reduce((sum, p) => sum + p.baselineKwh, 0);
    const totalProposed = points.reduce((sum, p) => sum + p.proposedKwh, 0);

    const endUses = [...endUseMap.values()]
      .sort((a, b) => b.proposedKwh - a.proposedKwh)
      .map((use) => ({
        name: use.name,
        baselineKwh: round(use.baselineKwh),
        proposedKwh: round(use.proposedKwh),
        savingsPercent: pct(use.baselineKwh, use.proposedKwh),
        sharePercent: totalProposed
          ? round((use.proposedKwh / totalProposed) * 100, 1)
          : null,
        proposedIntensity: area ? round(use.proposedKwh / area, 3) : null,
        baselineIntensity: area ? round(use.baselineKwh / area, 3) : null,
      }));

    const annualBaseline = annualRows
      .filter((r) => isBaseline(r.scenario))
      .reduce((s, r) => s + r.kwh, 0);
    const annualProposed = annualRows
      .filter((r) => !isBaseline(r.scenario))
      .reduce((s, r) => s + r.kwh, 0);

    const years = [...new Set(yearRows.map((row) => row.year))].map((year) => ({
      year,
      baselineKwh: round(
        yearRows
          .filter((r) => r.year === year && isBaseline(r.scenario))
          .reduce((s, r) => s + r.kwh, 0),
      ),
      proposedKwh: round(
        yearRows
          .filter((r) => r.year === year && !isBaseline(r.scenario))
          .reduce((s, r) => s + r.kwh, 0),
      ),
    }));

    return {
      ...base,
      available: true,
      window: { from, to, bucket, anchor },
      latest,
      totals: {
        baselineKwh: round(totalBaseline),
        proposedKwh: round(totalProposed),
        savingsKwh: round(totalBaseline - totalProposed),
        savingsPercent: pct(totalBaseline, totalProposed),
        baselineIntensity: area ? round(totalBaseline / area, 3) : null,
        proposedIntensity: area ? round(totalProposed / area, 3) : null,
        currentKwh: liveMap.size
          ? round([...liveMap.values()].reduce((sum, value) => sum + value, 0))
          : null,
        calibratedKwh: null,
      },
      annual: {
        year: anchorYear,
        baselineKwh: round(annualBaseline),
        proposedKwh: round(annualProposed),
        liveKwh: liveAnnual,
        savingsPercent: pct(annualBaseline, annualProposed),
        // Only part of the year may be modelled; say how much.
        coveredFrom:
          range.first.getUTCFullYear() === anchorYear
            ? range.first
            : new Date(Date.UTC(anchorYear, 0, 1)),
        coveredTo: anchor,
      },
      peakDemandKw: {
        baseline: round(peaks.find((p) => isBaseline(p.scenario))?.peak),
        proposed: round(peaks.find((p) => !isBaseline(p.scenario))?.peak),
        live: livePeak,
      },
      endUses,
      series,
      endUseSeries: endUses.map((use) => ({
        name: use.name,
        points: series.map((point) => {
          const value = endUseSeries.get(use.name)?.get(point.bucket);
          return {
            bucket: point.bucket,
            label: point.label,
            baselineKwh: round(value?.baselineKwh ?? 0),
            proposedKwh: round(value?.proposedKwh ?? 0),
          };
        }),
      })),
      years,
      weather: await this.weather(buildingId, from, to),
    };
  }

  /** Weather station readings for the building (or its organization) in the window. */
  /**
   * Weather readings per bucket (hour … year) for the Weather page:
   * one series per parameter with the average, minimum and maximum.
   */
  async weatherSeries(user: AuthenticatedUser, buildingId: string, fromInput?: string, toInput?: string, bucketInput?: string) {
    await this.building(user, buildingId);
    const from = new Date(fromInput ?? '');
    const to = new Date(toInput ?? '');
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || !(from < to))
      throw new BadRequestException('from and to must be dates, from before to.');
    const bucket: Bucket = BUCKETS.includes(bucketInput as Bucket) ? (bucketInput as Bucket) : autoBucket((to.getTime() - from.getTime()) / 86_400_000);
    if ((to.getTime() - from.getTime()) / BUCKET_MS[bucket] > 10_000) throw new BadRequestException('Too many points: choose a coarser view.');
    const building = await this.prisma.building.findUniqueOrThrow({ where: { id: buildingId }, select: { organizationId: true } });
    const station =
      (await this.prisma.weatherStation.findFirst({ where: { buildingId, isActive: true } })) ??
      (await this.prisma.weatherStation.findFirst({ where: { organizationId: building.organizationId, buildingId: null, isActive: true } }));
    if (!station) return { bucket, station: null, parameters: [] };
    const rows = await this.prisma.$queryRaw<{ id: string; name: string; unit: string | null; t: Date; avg: number; min: number; max: number }[]>`
      SELECT p."id", p."name", p."unit", date_trunc(${bucket}::text, w."recordedAt") AS t,
             AVG(w."value")::float AS avg, MIN(w."value")::float AS min, MAX(w."value")::float AS max
      FROM "WeatherReading" w JOIN "Parameter" p ON p."id" = w."parameterId"
      WHERE w."weatherStationId" = ${station.id} AND w."recordedAt" >= ${from} AND w."recordedAt" < ${to}
      GROUP BY 1, 2, 3, 4 ORDER BY 2, 4`;
    const byParam = new Map<string, { id: string; name: string; unit: string | null; points: { t: string; avg: number | null; min: number | null; max: number | null }[] }>();
    for (const r of rows) {
      const entry = byParam.get(r.id) ?? { id: r.id, name: r.name, unit: r.unit, points: [] };
      entry.points.push({ t: new Date(r.t).toISOString(), avg: round(r.avg), min: round(r.min), max: round(r.max) });
      byParam.set(r.id, entry);
    }
    return { bucket, station: { id: station.id, name: station.name, sourceName: station.sourceName }, parameters: [...byParam.values()] };
  }

  async weather(buildingId: string, from: Date | null, to: Date | null) {
    const building = await this.prisma.building.findUniqueOrThrow({
      where: { id: buildingId },
      select: { organizationId: true },
    });
    const station =
      (await this.prisma.weatherStation.findFirst({
        where: { buildingId, isActive: true },
      })) ??
      (await this.prisma.weatherStation.findFirst({
        where: {
          organizationId: building.organizationId,
          buildingId: null,
          isActive: true,
        },
      }));

    if (!station)
      return {
        available: false,
        reason: 'No weather station is linked to this building.',
        station: null,
        parameters: [],
      };

    const timeFilter =
      from && to
        ? Prisma.sql`AND w."recordedAt" >= ${from} AND w."recordedAt" < ${to}`
        : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      {
        parameter_id: string;
        name: string;
        unit: string | null;
        avg: number;
        min: number;
        max: number;
        latest: number;
        latest_at: Date;
        count: number;
      }[]
    >`
      SELECT p."id" AS parameter_id, p."name", p."unit",
             AVG(w."value")::float AS avg, MIN(w."value")::float AS min, MAX(w."value")::float AS max,
             (ARRAY_AGG(w."value" ORDER BY w."recordedAt" DESC))[1]::float AS latest,
             MAX(w."recordedAt") AS latest_at, COUNT(*)::int AS count
      FROM "WeatherReading" w
      JOIN "Parameter" p ON p."id" = w."parameterId"
      WHERE w."weatherStationId" = ${station.id} ${timeFilter}
      GROUP BY p."id", p."name", p."unit"
      ORDER BY p."name"`;

    return {
      available: rows.length > 0,
      reason: rows.length ? null : 'No weather readings in this period.',
      station: {
        id: station.id,
        name: station.name,
        sourceName: station.sourceName,
      },
      parameters: rows.map((row) => ({
        parameterId: row.parameter_id,
        name: row.name,
        unit: row.unit,
        average: round(row.avg),
        min: round(row.min),
        max: round(row.max),
        latest: round(row.latest),
        latestAt: row.latest_at,
        readings: row.count,
      })),
    };
  }

  /**
   * Metered energy (kWh per bucket): hourly average of every electricity /
   * power parameter (kW) per device/equipment, summed. kind LIVE reads the
   * LiveData table, PREDICTED the PredictedData table.
   */
  async meteredEnergy(
    buildingId: string,
    from: Date,
    to: Date,
    bucket: string,
    kind: ReadingKind = 'LIVE',
    endUseId?: string | null,
  ) {
    // A reading counts as energy when its item/parameter mapping is flagged as an
    // energy meter, or (for unmapped data) when it is an electric power value in kW.
    const endUseFilter = endUseId
      ? Prisma.sql`AND ap."endUseId" = ${endUseId}`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{ bucket: Date; kwh: number }[]>`
      SELECT date_trunc(${bucket}::text, hourly.h) AS bucket, SUM(hourly.v)::float AS kwh
      FROM (
        SELECT date_trunc('hour', t."recordedAt") AS h, t."entityId" AS e,
               t."parameterId", AVG(t."value") AS v
        FROM ${tableFor(kind)} t
        JOIN "Parameter" p ON p."id" = t."parameterId"
        LEFT JOIN "AssetParameter" ap ON ap."parameterId" = t."parameterId"
             AND ap."deviceId" IS NOT DISTINCT FROM t."deviceId" AND ap."equipmentId" IS NOT DISTINCT FROM t."equipmentId"
        WHERE t."buildingId" = ${buildingId}
          AND (ap."isEnergyMeter" = true OR (${Prisma.raw(ENERGY_PARAMETER_FILTER)}))
          ${endUseFilter}
          AND t."recordedAt" >= ${from} AND t."recordedAt" < ${to}
        GROUP BY 1, 2, 3
      ) hourly
      GROUP BY 1
      ORDER BY 1`;
    return new Map<string, number>(
      rows.map(
        (row) =>
          [new Date(row.bucket).toISOString(), Number(row.kwh)] as [
            string,
            number,
          ],
      ),
    );
  }

  /** Predicted energy (kWh per bucket) for one scenario type. */
  async scenarioEnergy(
    buildingId: string,
    scenarioType: string,
    from: Date,
    to: Date,
    bucket: string,
    endUseId?: string | null,
  ) {
    const rows = await this.prisma.$queryRaw<{ bucket: Date; kwh: number }[]>`
      SELECT date_trunc(${bucket}::text, r."recordedAt") AS bucket, SUM(r."value")::float AS kwh
      FROM "EnergyScenarioResult" r
      JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
      WHERE s."buildingId" = ${buildingId} AND s."isActive" = true AND s."scenarioType" = ${scenarioType}
        AND r."periodType" = 'HOURLY' AND r."recordedAt" >= ${from} AND r."recordedAt" < ${to}
        ${endUseId ? Prisma.sql`AND r."endUseId" = ${endUseId}` : Prisma.empty}
      GROUP BY 1 ORDER BY 1`;
    return new Map<string, number>(
      rows.map(
        (row) =>
          [new Date(row.bucket).toISOString(), Number(row.kwh)] as [
            string,
            number,
          ],
      ),
    );
  }

  /** Years that have live or predicted energy data for the building. */
  async energyYears(buildingId: string) {
    const predictedRows = await this.prisma.$queryRaw<{ year: number }[]>`
      SELECT DISTINCT EXTRACT(YEAR FROM r."recordedAt")::int AS year
      FROM "EnergyScenarioResult" r JOIN "EnergyScenario" s ON s."id" = r."scenarioId"
      WHERE s."buildingId" = ${buildingId} AND s."isActive" = true`;
    // Years that really have live data (one index lookup per year, no full scan).
    const [span] = await this.prisma.$queryRaw<
      { first: Date | null; last: Date | null }[]
    >`
      SELECT MIN(t."recordedAt") AS first, MAX(t."recordedAt") AS last FROM "LiveData" t WHERE t."buildingId" = ${buildingId}`;
    const live: number[] = [];
    if (span?.first && span?.last) {
      const rows = await this.prisma.$queryRaw<{ year: number }[]>`
        SELECT y::int AS year FROM generate_series(${new Date(span.first).getUTCFullYear()}::int, ${new Date(span.last).getUTCFullYear()}::int) y
        WHERE EXISTS (SELECT 1 FROM "LiveData" t WHERE t."buildingId" = ${buildingId}
                        AND t."recordedAt" >= make_timestamp(y::int, 1, 1, 0, 0, 0) AND t."recordedAt" < make_timestamp(y::int + 1, 1, 1, 0, 0, 0))
        ORDER BY 1 DESC`;
      live.push(...rows.map((row) => Number(row.year)));
    }
    const predicted = [
      ...new Set<number>(predictedRows.map((r) => Number(r.year))),
    ].sort((a, b) => b - a);
    return {
      all: [...new Set<number>([...live, ...predicted])].sort((a, b) => b - a),
      live,
      predicted,
    };
  }

  /**
   * Same calendar window in several years, aligned on one x axis:
   *   day   (MM-DD)        → 24 hourly points
   *   range (MM-DD..MM-DD) → one point per day (hourly when ≤ 2 days)
   *   month (1-12)         → one point per day of the month
   *   year                 → 12 monthly points
   */
  async compare(
    user: AuthenticatedUser,
    buildingId: string,
    input: {
      view?: string;
      date?: string;
      from?: string;
      to?: string;
      month?: string;
      years?: string;
      endUseId?: string;
      bucket?: string;
    },
  ) {
    await this.building(user, buildingId);
    const view = (input.view ?? 'month') as 'day' | 'range' | 'month' | 'year';
    if (!['day', 'range', 'month', 'year'].includes(view))
      throw new BadRequestException('view must be day, range, month or year.');
    const available = await this.energyYears(buildingId);
    let years: number[] = (input.years ?? '')
      .split(',')
      .map((y) => Number(y.trim()))
      .filter((y) => Number.isInteger(y) && y > 1990 && y < 2200);
    if (!years.length) years = available.all.slice(0, 3);
    if (years.length > 10)
      throw new BadRequestException('Compare at most 10 years.');

    const md = (value: string | undefined, name: string) => {
      const match = (value ?? '').match(/^(\d{1,2})-(\d{1,2})$/);
      if (!match) throw new BadRequestException(`${name} must be MM-DD.`);
      return { month: Number(match[1]) - 1, day: Number(match[2]) };
    };

    const HOUR = 3_600_000;
    const DAY = 24 * HOUR;
    const MONTHS = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];

    // Window for a given year + x-axis definition.
    let bucket: 'hour' | 'day' | 'month';
    let labels: string[];
    let windowFor: (year: number) => { from: Date; to: Date } | null;

    if (view === 'day') {
      const d = md(input.date, 'date');
      bucket = 'hour';
      labels = Array.from(
        { length: 24 },
        (_, h) => `${String(h).padStart(2, '0')}:00`,
      );
      windowFor = (year) => {
        const from = new Date(Date.UTC(year, d.month, d.day));
        if (from.getUTCMonth() !== d.month) return null; // 29 Feb in a non-leap year
        return { from, to: new Date(from.getTime() + DAY) };
      };
    } else if (view === 'range') {
      const a = md(input.from, 'from');
      const b = md(input.to, 'to');
      const wraps = b.month < a.month || (b.month === a.month && b.day < a.day);
      const spanDays = (year: number) =>
        Math.round(
          (Date.UTC(year + (wraps ? 1 : 0), b.month, b.day) -
            Date.UTC(year, a.month, a.day)) /
            DAY,
        ) + 1;
      const refYear = years[0] ?? new Date().getUTCFullYear();
      const days = spanDays(refYear);
      if (days > 370)
        throw new BadRequestException('A range can cover at most one year.');
      // "View as": hour (≤ 31 days), day, or month; default by length.
      const asked = input.bucket;
      bucket =
        asked === 'hour' && days <= 31
          ? 'hour'
          : asked === 'day'
            ? 'day'
            : asked === 'month'
              ? 'month'
              : days <= 1
                ? 'hour'
                : days <= 31
                  ? 'day'
                  : 'month';
      const ref = Date.UTC(refYear, a.month, a.day);
      const refEnd = new Date(ref + (days - 1) * DAY);
      labels =
        bucket === 'month'
          ? Array.from(
              {
                length:
                  (refEnd.getUTCFullYear() - new Date(ref).getUTCFullYear()) * 12 +
                  refEnd.getUTCMonth() -
                  new Date(ref).getUTCMonth() +
                  1,
              },
              (_, i) => MONTHS[(new Date(ref).getUTCMonth() + i) % 12],
            )
          : bucket === 'hour'
          ? Array.from({ length: days * 24 }, (_, i) => {
              const t = new Date(ref + i * HOUR);
              return `${String(t.getUTCDate()).padStart(2, '0')} ${MONTHS[t.getUTCMonth()]} ${String(t.getUTCHours()).padStart(2, '0')}:00`;
            })
          : Array.from({ length: days }, (_, i) => {
              const t = new Date(ref + i * DAY);
              return `${String(t.getUTCDate()).padStart(2, '0')} ${MONTHS[t.getUTCMonth()]}`;
            });
      windowFor = (year) => {
        const from = new Date(Date.UTC(year, a.month, a.day));
        return { from, to: new Date(from.getTime() + spanDays(year) * DAY) };
      };
    } else if (view === 'month') {
      const month = Number(input.month ?? new Date().getUTCMonth() + 1) - 1;
      if (!(month >= 0 && month <= 11))
        throw new BadRequestException('month must be 1-12.');
      bucket = 'day';
      labels = Array.from({ length: 31 }, (_, i) => String(i + 1));
      windowFor = (year) => ({
        from: new Date(Date.UTC(year, month, 1)),
        to: new Date(Date.UTC(year, month + 1, 1)),
      });
    } else {
      bucket = 'month';
      labels = MONTHS;
      windowFor = (year) => ({
        from: new Date(Date.UTC(year, 0, 1)),
        to: new Date(Date.UTC(year + 1, 0, 1)),
      });
    }

    const indexOf = (time: Date, from: Date) =>
      bucket === 'month'
        ? (time.getUTCFullYear() - from.getUTCFullYear()) * 12 +
          time.getUTCMonth() -
          from.getUTCMonth()
        : Math.round(
            (time.getTime() - from.getTime()) /
              (bucket === 'hour' ? HOUR : DAY),
          );

    const toSeries = (map: Map<string, number>, from: Date) => {
      const values: (number | null)[] = labels.map(() => null);
      for (const [iso, kwh] of map) {
        const index = indexOf(new Date(iso), from);
        if (index >= 0 && index < values.length) values[index] = round(kwh);
      }
      return values;
    };
    const total = (values: (number | null)[]) => {
      const present = values.filter((v): v is number => v !== null);
      return present.length
        ? round(present.reduce((sum, v) => sum + v, 0))
        : null;
    };

    type YearSeries = {
      year: number;
      from: Date | null;
      to: Date | null;
      live: (number | null)[];
      predicted: (number | null)[];
      baseline: (number | null)[];
      totals: {
        live: number | null;
        predicted: number | null;
        baseline: number | null;
      };
    };
    const series: YearSeries[] = [];
    for (const year of [...new Set(years)].sort((a, b) => b - a)) {
      const window = windowFor(year);
      if (!window) {
        series.push({
          year,
          from: null,
          to: null,
          live: labels.map(() => null),
          predicted: labels.map(() => null),
          baseline: labels.map(() => null),
          totals: { live: null, predicted: null, baseline: null },
        });
        continue;
      }
      const [live, predicted, baseline] = await Promise.all([
        this.meteredEnergy(
          buildingId,
          window.from,
          window.to,
          bucket,
          'LIVE',
          input.endUseId,
        ),
        this.scenarioEnergy(
          buildingId,
          'PROPOSED',
          window.from,
          window.to,
          bucket,
          input.endUseId,
        ),
        this.scenarioEnergy(
          buildingId,
          'BASELINE',
          window.from,
          window.to,
          bucket,
          input.endUseId,
        ),
      ]);
      const l = toSeries(live, window.from);
      const p = toSeries(predicted, window.from);
      const b = toSeries(baseline, window.from);
      series.push({
        year,
        from: window.from,
        to: window.to,
        live: l,
        predicted: p,
        baseline: b,
        totals: { live: total(l), predicted: total(p), baseline: total(b) },
      });
    }

    return {
      buildingId,
      view,
      bucket,
      unit: 'kWh',
      labels,
      availableYears: available,
      series,
    };
  }

  /** Whether any live (BMS) data exists for the building. */
  async liveStatus(buildingId: string) {
    // Count is capped so the check stays fast on years of minute data.
    const [row] = await this.prisma.$queryRaw<
      { count: number; latest: Date | null }[]
    >`
      SELECT (SELECT COUNT(*) FROM (SELECT 1 FROM "LiveData" t WHERE t."buildingId" = ${buildingId} LIMIT 1000000) c)::int AS count,
             (SELECT MAX(t."recordedAt") FROM "LiveData" t WHERE t."buildingId" = ${buildingId}) AS latest`;
    return {
      available: (row?.count ?? 0) > 0,
      readings: row?.count ?? 0,
      latestAt: row?.latest ?? null,
      reason: row?.count
        ? null
        : 'Live BMS data is not connected yet. Figures shown are predicted (model) values.',
    };
  }
}
