import { Injectable } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ENERGY_PARAMETER_FILTER } from '../analytics/energy.service';
import { ReadingKind, tableFor } from '../readings/reading-tables';

/**
 * Energy-optimisation analysis for one building.
 *
 * All figures are computed here, in the database, so they are exact; the AI
 * model only explains them and turns them into an action plan. Each finding
 * carries concrete measures from an engineering playbook, so even a small
 * local model can give specific advice ("put AHU-01 on a time schedule")
 * instead of generic steps.
 */

type Measure = string;

export type Opportunity = {
  type: string;
  priority: 'high' | 'medium' | 'low';
  item: string | null;
  finding: string;
  estimatedSavingKwh: number | null;
};

const PLAYBOOK: Record<string, Measure[]> = {
  HIGH_NIGHT_LOAD: [
    'Check the BMS time schedule for this item and switch it off or to unoccupied mode outside use hours',
    'Use optimum start/stop so it starts only as early as needed to reach setpoint',
    'Widen the setpoint deadband at night (e.g. cooling 26–28 °C) instead of full operation',
    'Look for overrides left in "hand"/manual mode and for faulty occupancy sensors',
  ],
  ALWAYS_ON: [
    'Confirm whether 24/7 operation is really required; if not, add a schedule or interlock',
    'Add occupancy or demand control (CO₂ / presence) so it runs only when needed',
    'If it must run 24/7, reduce speed/output at low demand (VSD, reset of setpoints)',
  ],
  PEAK_DEMAND: [
    'Stagger the start-up of large loads (chillers, AHUs, pumps) instead of starting them together',
    'Pre-cool the building in the early morning and allow a slightly higher setpoint at peak hours',
    'Set demand limiting in the BMS for the peak window',
    'Shift non-urgent loads (water heating, pumps, charging) out of the peak hours',
  ],
  HIGH_BASE_LOAD: [
    'Walk the building at night: list everything that stays on (lighting, fans, pumps, IT, water heaters)',
    'Put lighting and small power on timers / occupancy sensors',
    'Check for simultaneous heating and cooling and for pumps running with no demand',
  ],
  LIVE_ABOVE_PREDICTED: [
    'Compare the BMS setpoints and schedules with the design assumptions of the energy model',
    'Inspect the equipment: dirty filters/coils, refrigerant charge, belt and bearing condition',
    'Check that controls (valves, dampers, VSDs) respond and are not stuck',
  ],
  LOW_COP: [
    'Clean condenser and evaporator coils; check refrigerant charge and airflow',
    'Raise the chilled-water / supply-air temperature setpoint where comfort allows (reset by load)',
    'Avoid short-cycling: check staging, minimum run times and sizing',
  ],
  WEEKEND_LOAD: [
    'Add a weekend schedule (or holiday calendar) in the BMS for this item',
    'Check that weekend overrides are not left on after events or maintenance',
  ],
  TOP_CONSUMER: [
    'Focus tuning and maintenance on this item first — it has the largest share of energy',
    'Review its setpoints, schedule and part-load control (VSD, staging)',
  ],
  VOLTAGE_OUT_OF_RANGE: [
    'Ask the electrical contractor to check transformer tap settings and supply voltage',
    'Consider voltage optimisation (stabiliser / VO unit) if the supply is consistently high',
    'Check cable sizing and loose connections where voltage drops under load',
  ],
  LOW_POWER_FACTOR: [
    'Install or service power-factor-correction capacitors',
    'Check motors running lightly loaded; use VSDs or right-size them',
  ],
};

const n = (value: unknown, digits = 1) => {
  const number = Number(value);
  return Number.isFinite(number) ? Number(number.toFixed(digits)) : null;
};

/** ISO weekday numbers (1 = Monday) of the weekend, by time zone. */
function weekendDays(timezone: string) {
  const friSat = [
    'Asia/Riyadh',
    'Asia/Qatar',
    'Asia/Kuwait',
    'Asia/Bahrain',
    'Asia/Muscat',
    'Asia/Baghdad',
    'Asia/Aden',
  ];
  return friSat.includes(timezone) ? [5, 6] : [6, 7];
}

@Injectable()
export class OptimizationService {
  constructor(private readonly prisma: PrismaService) {}

  async analyze(
    buildingId: string,
    args: { from?: string; to?: string; dataKind?: string; days?: number } = {},
  ) {
    const building = await this.prisma.building.findUnique({
      where: { id: buildingId },
      select: { name: true, timezone: true },
    });
    const tzRows = await this.prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = ${building?.timezone ?? 'UTC'}) AS ok`;
    const timezone =
      tzRows[0]?.ok && building?.timezone ? building.timezone : 'UTC';
    const weekend = weekendDays(timezone);

    // Live data when the building has it, otherwise the predicted (design) data.
    const ranges = await this.prisma.$queryRaw<
      { kind: ReadingKind; last: Date | null }[]
    >`
      SELECT 'LIVE' AS kind, MAX("recordedAt") AS last FROM "LiveData" WHERE "buildingId" = ${buildingId}
      UNION ALL
      SELECT 'PREDICTED', MAX("recordedAt") FROM "PredictedData" WHERE "buildingId" = ${buildingId}`;
    const lastOf = (kind: ReadingKind) =>
      ranges.find((row) => row.kind === kind)?.last ?? null;
    const requested = String(args.dataKind ?? '').toUpperCase();
    const kind: ReadingKind =
      requested === 'PREDICTED' || requested === 'LIVE'
        ? (requested as ReadingKind)
        : lastOf('LIVE')
          ? 'LIVE'
          : 'PREDICTED';
    const last = lastOf(kind);
    if (!last) {
      return {
        dataUsed: null,
        message:
          'No live or predicted energy data is stored for this building yet, so no optimisation figures can be calculated.',
      };
    }
    const days = Math.min(Math.max(Number(args.days) || 30, 1), 366);
    const to = args.to
      ? new Date(args.to)
      : new Date(last.getTime() + 3600_000);
    const from = args.from
      ? new Date(args.from)
      : new Date(to.getTime() - days * 86_400_000);
    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      from >= to
    )
      return { error: 'from / to must be valid dates with from before to.' };

    const table = tableFor(kind);
    const energyFilter = Prisma.raw(ENERGY_PARAMETER_FILTER);
    const weekendSql = Prisma.raw(weekend.join(','));

    // Hourly electric power per item (kW → kWh per hour), in building local time.
    const items = await this.prisma.$queryRaw<
      {
        entity_id: string;
        label: string;
        end_use: string | null;
        kwh: number;
        hours: number;
        peak_kw: number;
        day_kw: number | null;
        night_kw: number | null;
        weekday_kw: number | null;
        weekend_kw: number | null;
        night_kwh: number | null;
        run_hours: number;
      }[]
    >`
      WITH hourly AS (
        SELECT t."entityId" AS entity_id, date_trunc('hour', t."recordedAt") AS hour,
               t."parameterId", AVG(t."value") AS kw
        FROM ${table} t
        JOIN "Parameter" p ON p."id" = t."parameterId"
        LEFT JOIN "AssetParameter" ap ON ap."parameterId" = t."parameterId"
             AND ap."deviceId" IS NOT DISTINCT FROM t."deviceId" AND ap."equipmentId" IS NOT DISTINCT FROM t."equipmentId"
        WHERE t."buildingId" = ${buildingId}
          AND (ap."isEnergyMeter" = true OR (${energyFilter}))
          AND t."recordedAt" >= ${from} AND t."recordedAt" < ${to}
        GROUP BY 1, 2, 3
      ), per_item AS (
        SELECT entity_id, hour, SUM(kw) AS kw,
               (hour AT TIME ZONE 'UTC') AT TIME ZONE ${timezone} AS local
        FROM hourly GROUP BY 1, 2
      ), marked AS (
        SELECT *, EXTRACT(HOUR FROM local) AS h, EXTRACT(ISODOW FROM local) AS dow,
               MAX(kw) OVER (PARTITION BY entity_id) AS item_peak
        FROM per_item
      )
      SELECT m.entity_id,
             CASE WHEN COALESCE(d."name", e."name") IS NOT NULL AND COALESCE(d."name", e."name") <> COALESCE(d."tag", e."tag", '')
                  THEN CONCAT(COALESCE(d."tag", e."tag", ''), CASE WHEN COALESCE(d."tag", e."tag") IS NULL THEN '' ELSE ' (' END, COALESCE(d."name", e."name"), CASE WHEN COALESCE(d."tag", e."tag") IS NULL THEN '' ELSE ')' END)
                  ELSE COALESCE(d."tag", e."tag", m.entity_id) END AS label,
             (SELECT eu."name" FROM "AssetParameter" a JOIN "EnergyEndUse" eu ON eu."id" = a."endUseId"
               WHERE COALESCE(a."deviceId", a."equipmentId") = m.entity_id LIMIT 1) AS end_use,
             SUM(m.kw)::float AS kwh,
             COUNT(*)::int AS hours,
             MAX(m.kw)::float AS peak_kw,
             AVG(m.kw) FILTER (WHERE m.h BETWEEN 8 AND 17)::float AS day_kw,
             AVG(m.kw) FILTER (WHERE m.h BETWEEN 0 AND 4)::float AS night_kw,
             AVG(m.kw) FILTER (WHERE m.dow NOT IN (${weekendSql}))::float AS weekday_kw,
             AVG(m.kw) FILTER (WHERE m.dow IN (${weekendSql}))::float AS weekend_kw,
             SUM(m.kw) FILTER (WHERE m.h >= 22 OR m.h < 6)::float AS night_kwh,
             COUNT(*) FILTER (WHERE m.kw > 0.05 * NULLIF(m.item_peak, 0))::int AS run_hours
      FROM marked m
      LEFT JOIN "Device" d ON d."id" = m.entity_id
      LEFT JOIN "Equipment" e ON e."id" = m.entity_id
      GROUP BY m.entity_id, label
      ORDER BY kwh DESC`;

    if (!items.length) {
      return {
        dataUsed: { kind, from: from.toISOString(), to: to.toISOString() },
        message: `No electric power (kW) data between ${from.toISOString().slice(0, 10)} and ${to.toISOString().slice(0, 10)}. The latest ${kind === 'LIVE' ? 'live' : 'predicted'} data is from ${last.toISOString().slice(0, 10)}; if that is inside the period, the kW points are not marked as energy meters (Devices / Equipment → Parameters).`,
      };
    }

    // Building load profile: base load, peak and when it happens.
    const [profile] = await this.prisma.$queryRaw<
      {
        hours: number;
        avg_kw: number;
        peak_kw: number;
        peak_at: Date;
        base_kw: number;
        night_share: number;
      }[]
    >`
      WITH hourly AS (
        SELECT date_trunc('hour', t."recordedAt") AS hour, t."entityId", t."parameterId", AVG(t."value") AS kw
        FROM ${table} t
        JOIN "Parameter" p ON p."id" = t."parameterId"
        LEFT JOIN "AssetParameter" ap ON ap."parameterId" = t."parameterId"
             AND ap."deviceId" IS NOT DISTINCT FROM t."deviceId" AND ap."equipmentId" IS NOT DISTINCT FROM t."equipmentId"
        WHERE t."buildingId" = ${buildingId}
          AND (ap."isEnergyMeter" = true OR (${energyFilter}))
          AND t."recordedAt" >= ${from} AND t."recordedAt" < ${to}
        GROUP BY 1, 2, 3
      ), building AS (
        SELECT hour, SUM(kw) AS kw, EXTRACT(HOUR FROM (hour AT TIME ZONE 'UTC') AT TIME ZONE ${timezone}) AS h
        FROM hourly GROUP BY hour
      )
      SELECT COUNT(*)::int AS hours, AVG(kw)::float AS avg_kw, MAX(kw)::float AS peak_kw,
             ((ARRAY_AGG(hour ORDER BY kw DESC))[1] AT TIME ZONE 'UTC') AT TIME ZONE ${timezone} AS peak_at,
             PERCENTILE_CONT(0.1) WITHIN GROUP (ORDER BY kw)::float AS base_kw,
             (SUM(kw) FILTER (WHERE h >= 22 OR h < 6) / NULLIF(SUM(kw), 0))::float AS night_share
      FROM building`;

    // Live vs predicted energy per item for the same period (only when both exist).
    const comparison =
      lastOf('LIVE') && lastOf('PREDICTED')
        ? await this.prisma.$queryRaw<
            {
              entity_id: string;
              live_kwh: number;
              predicted_kwh: number;
              hours: number;
            }[]
          >`
            WITH hourly AS (
              SELECT t."kind", t."entityId" AS entity_id, date_trunc('hour', t."recordedAt") AS hour, t."parameterId", AVG(t."value") AS kw
              FROM (
                SELECT 'LIVE' AS kind, "entityId", "deviceId", "equipmentId", "parameterId", "recordedAt", "value" FROM "LiveData" WHERE "buildingId" = ${buildingId} AND "recordedAt" >= ${from} AND "recordedAt" < ${to}
                UNION ALL
                SELECT 'PREDICTED', "entityId", "deviceId", "equipmentId", "parameterId", "recordedAt", "value" FROM "PredictedData" WHERE "buildingId" = ${buildingId} AND "recordedAt" >= ${from} AND "recordedAt" < ${to}
              ) t
              JOIN "Parameter" p ON p."id" = t."parameterId"
              LEFT JOIN "AssetParameter" ap ON ap."parameterId" = t."parameterId"
                   AND ap."deviceId" IS NOT DISTINCT FROM t."deviceId" AND ap."equipmentId" IS NOT DISTINCT FROM t."equipmentId"
              WHERE (ap."isEnergyMeter" = true OR (${energyFilter}))
              GROUP BY 1, 2, 3, 4
            )
            , per_hour AS (
              SELECT entity_id, hour,
                     SUM(kw) FILTER (WHERE kind = 'LIVE') AS live,
                     SUM(kw) FILTER (WHERE kind = 'PREDICTED') AS predicted
              FROM hourly GROUP BY 1, 2
            )
            -- Only hours that have both a measured and a design value are compared.
            SELECT entity_id, SUM(live)::float AS live_kwh, SUM(predicted)::float AS predicted_kwh, COUNT(*)::int AS hours
            FROM per_hour WHERE live IS NOT NULL AND predicted IS NOT NULL
            GROUP BY entity_id HAVING COUNT(*) >= 24 AND SUM(predicted) > 0`
        : [];

    // Efficiency and power-quality points, when they are measured.
    const quality = await this.prisma.$queryRaw<
      {
        entity_id: string;
        parameter: string;
        unit: string | null;
        avg: number;
        min: number;
        max: number;
      }[]
    >`
      SELECT t."entityId" AS entity_id, p."name" AS parameter, p."unit",
             AVG(t."value")::float AS avg, MIN(t."value")::float AS min, MAX(t."value")::float AS max
      FROM ${table} t JOIN "Parameter" p ON p."id" = t."parameterId"
      WHERE t."buildingId" = ${buildingId} AND t."recordedAt" >= ${from} AND t."recordedAt" < ${to}
        AND (p."name" ~* '(\\mcop\\M|eer|volt|power factor|\\mpf\\M|cos ?phi)' OR p."unit" ~* '^v$')
      GROUP BY 1, 2, 3`;

    const total = items.reduce((sum, item) => sum + (item.kwh ?? 0), 0);
    const labelOf = new Map(items.map((item) => [item.entity_id, item.label]));
    const opportunities: Opportunity[] = [];
    const add = (o: Opportunity) => opportunities.push(o);

    for (const item of items) {
      const share = total > 0 ? item.kwh / total : 0;
      if (share < 0.02) continue; // too small to matter
      const ratio =
        item.day_kw && item.day_kw > 0 && item.night_kw !== null
          ? item.night_kw / item.day_kw
          : null;
      const runShare = item.hours ? item.run_hours / item.hours : 0;
      if (runShare > 0.9 && ratio !== null && ratio > 0.6) {
        add({
          type: 'ALWAYS_ON',
          priority: share > 0.15 ? 'high' : 'medium',
          item: item.label,
          finding: `${item.label} runs ${Math.round(runShare * 100)}% of all hours; at night (00–05) it still draws ${Math.round(ratio * 100)}% of its daytime power.`,
          estimatedSavingKwh: n((item.night_kwh ?? 0) * 0.5, 0),
        });
      } else if (ratio !== null && ratio > 0.4) {
        add({
          type: 'HIGH_NIGHT_LOAD',
          priority: share > 0.15 ? 'high' : 'medium',
          item: item.label,
          finding: `${item.label} draws ${Math.round(ratio * 100)}% of its daytime power at night (00–05): ${n(item.night_kw)} kW vs ${n(item.day_kw)} kW. Night-time use 22:00–06:00: ${n(item.night_kwh, 0)} kWh.`,
          estimatedSavingKwh: n((item.night_kwh ?? 0) * 0.5, 0),
        });
      }
      if (
        item.weekend_kw !== null &&
        item.weekday_kw &&
        item.weekend_kw > 0.8 * item.weekday_kw &&
        share > 0.05
      ) {
        add({
          type: 'WEEKEND_LOAD',
          priority: 'low',
          item: item.label,
          finding: `${item.label} uses almost as much at weekends (${n(item.weekend_kw)} kW) as on weekdays (${n(item.weekday_kw)} kW).`,
          estimatedSavingKwh: null,
        });
      }
    }
    items.slice(0, 3).forEach((item) => {
      if (total > 0 && item.kwh / total >= 0.15)
        add({
          type: 'TOP_CONSUMER',
          priority: 'medium',
          item: item.label,
          finding: `${item.label} is ${Math.round((item.kwh / total) * 100)}% of the metered energy (${n(item.kwh, 0)} kWh); peak ${n(item.peak_kw)} kW.`,
          estimatedSavingKwh: n(item.kwh * 0.1, 0),
        });
    });
    if (profile && profile.avg_kw > 0) {
      if (profile.peak_kw > 2 * profile.avg_kw)
        add({
          type: 'PEAK_DEMAND',
          priority: 'medium',
          item: null,
          finding: `Building peak ${n(profile.peak_kw)} kW on ${new Date(profile.peak_at).toISOString().slice(0, 16).replace('T', ' ')} (local) is ${n(profile.peak_kw / profile.avg_kw)}× the average load of ${n(profile.avg_kw)} kW.`,
          estimatedSavingKwh: null,
        });
      if (profile.base_kw / profile.avg_kw > 0.4)
        add({
          type: 'HIGH_BASE_LOAD',
          priority: 'high',
          item: null,
          finding: `The building never drops below about ${n(profile.base_kw)} kW (10th percentile) — ${Math.round((profile.base_kw / profile.avg_kw) * 100)}% of its average load. ${Math.round((profile.night_share ?? 0) * 100)}% of all energy is used between 22:00 and 06:00.`,
          estimatedSavingKwh: n(profile.base_kw * 0.25 * profile.hours, 0),
        });
    }
    for (const row of comparison) {
      const deviation = (row.live_kwh - row.predicted_kwh) / row.predicted_kwh;
      if (deviation > 0.15)
        add({
          type: 'LIVE_ABOVE_PREDICTED',
          priority: deviation > 0.4 ? 'high' : 'medium',
          item: labelOf.get(row.entity_id) ?? row.entity_id,
          finding: `${labelOf.get(row.entity_id) ?? row.entity_id} used ${n(row.live_kwh, 0)} kWh measured vs ${n(row.predicted_kwh, 0)} kWh in the design model over the same ${row.hours} hours (+${Math.round(deviation * 100)}%).`,
          estimatedSavingKwh: n(row.live_kwh - row.predicted_kwh, 0),
        });
    }
    const measured: string[] = [];
    for (const row of quality) {
      const label = labelOf.get(row.entity_id) ?? row.entity_id;
      if (/cop|eer/i.test(row.parameter)) {
        measured.push('efficiency (COP)');
        if (row.avg > 0 && row.avg < 2.5)
          add({
            type: 'LOW_COP',
            priority: 'medium',
            item: label,
            finding: `${label} average ${row.parameter} is ${n(row.avg, 2)} (min ${n(row.min, 2)}); below about 2.5 is poor for cooling equipment.`,
            estimatedSavingKwh: null,
          });
      } else if (/volt/i.test(row.parameter) || /^v$/i.test(row.unit ?? '')) {
        measured.push('voltage');
        const nominal = row.avg > 300 ? 400 : row.avg > 180 ? 230 : null;
        if (nominal && (row.max > nominal * 1.06 || row.min < nominal * 0.94))
          add({
            type: 'VOLTAGE_OUT_OF_RANGE',
            priority: 'medium',
            item: label,
            finding: `${label} voltage ranges ${n(row.min)}–${n(row.max)} V (average ${n(row.avg)} V) against a nominal ${nominal} V (±6%).`,
            estimatedSavingKwh: null,
          });
      } else {
        measured.push('power factor');
        if (row.avg > 0 && row.avg < 0.9)
          add({
            type: 'LOW_POWER_FACTOR',
            priority: 'medium',
            item: label,
            finding: `${label} average power factor is ${n(row.avg, 2)} (target ≥ 0.95).`,
            estimatedSavingKwh: null,
          });
      }
    }

    const rank = { high: 0, medium: 1, low: 2 } as const;
    opportunities.sort(
      (a, b) =>
        rank[a.priority] - rank[b.priority] ||
        (b.estimatedSavingKwh ?? 0) - (a.estimatedSavingKwh ?? 0),
    );
    const notMeasured = ['voltage', 'power factor', 'efficiency (COP)'].filter(
      (name) => !measured.includes(name),
    );

    return {
      dataUsed: {
        kind:
          kind === 'LIVE'
            ? 'live (measured)'
            : 'predicted (design model — no live data yet)',
        from: from.toISOString().slice(0, 10),
        to: to.toISOString().slice(0, 10),
        hoursWithData: profile?.hours ?? null,
        timezone,
        weekend: weekend.map(
          (day) => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][day - 1],
        ),
      },
      opportunities: opportunities
        .slice(0, 8)
        .map(({ item: _item, ...rest }) => rest),
      // Engineering measures for each kind of finding above (the "how").
      howToFix: Object.fromEntries(
        [...new Set(opportunities.slice(0, 8).map((o) => o.type))].map(
          (type) => [type, (PLAYBOOK[type] ?? []).slice(0, 3)],
        ),
      ),
      building: {
        totalKwh: n(total, 0),
        averageKw: n(profile?.avg_kw),
        peakKw: n(profile?.peak_kw),
        baseLoadKw: n(profile?.base_kw),
        nightShareOfEnergy:
          profile?.night_share != null
            ? `${Math.round(profile.night_share * 100)}%`
            : null,
      },
      topConsumers: items.slice(0, 6).map((item) => ({
        item: item.label,
        endUse: item.end_use,
        kwh: n(item.kwh, 0),
        share: total > 0 ? `${Math.round((item.kwh / total) * 100)}%` : null,
        peakKw: n(item.peak_kw),
        dayKw: n(item.day_kw),
        nightKw: n(item.night_kw),
      })),
      notMeasured: notMeasured.length
        ? `Not measured in this building: ${notMeasured.join(', ')}. Advice on these needs meters/BMS points for them.`
        : null,
      note: 'Savings are rough estimates (e.g. halving night-time use); confirm on site before acting.',
    };
  }
}
