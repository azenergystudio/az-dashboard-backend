import { BadRequestException, Injectable } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { FindingCategory, guidanceFor, valueKind } from './guidance';

export type DiagnosisScope = 'building' | 'device' | 'equipment';
export type FindingSeverity = 'critical' | 'warning' | 'info';

export type Finding = {
  id: string;
  severity: FindingSeverity;
  category: FindingCategory;
  title: string;
  detail: string;
  recommendations: string[];
  entityType?: 'DEVICE' | 'EQUIPMENT';
  entityId?: string;
  entityTag?: string | null;
  room?: string | null;
  parameter?: string | null;
  unit?: string | null;
  evidence?: Record<string, number | string | null>;
};

export type Diagnosis = {
  scope: DiagnosisScope;
  buildingId: string;
  target: {
    type: DiagnosisScope;
    id: string;
    label: string;
    room?: string | null;
    floor?: string | null;
    typeName?: string | null;
  };
  generatedAt: string;
  healthScore: number;
  status: 'good' | 'attention' | 'critical';
  counts: {
    critical: number;
    warning: number;
    info: number;
    assets: number;
    parameters: number;
    liveParameters: number;
  };
  findings: Finding[];
  insights: { label: string; value: string; detail?: string }[];
  /** Plain-language explanation from the local AI model (only when requested). */
  explanation?: string | null;
};

type Entity = {
  entity_type: 'DEVICE' | 'EQUIPMENT';
  id: string;
  tag: string | null;
  name: string | null;
  room: string | null;
  floor: string | null;
  type_name: string | null;
};

const MAX_FINDINGS = 200;

/**
 * Rule-based diagnosis of a building, a device or an equipment item. Runs only
 * when a user asks for it (no background jobs). Every query is limited to the
 * requested building after an organization check. The AI model, when one is
 * configured, only explains these findings — it never sees other buildings.
 */
@Injectable()
export class DiagnosisService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  /** Resolves and checks the target; returns the building it belongs to. */
  async resolve(
    user: AuthenticatedUser,
    scope: DiagnosisScope,
    buildingId?: string,
    entityId?: string,
  ) {
    if (scope === 'building') {
      if (!buildingId) throw new BadRequestException('buildingId is required.');
      await this.tenancy.assertBuilding(user, buildingId);
      return { buildingId, entityId: undefined as string | undefined };
    }
    if (!entityId)
      throw new BadRequestException(
        'entityId is required for a device or equipment diagnosis.',
      );
    const item =
      scope === 'device'
        ? await this.tenancy.assertDevice(user, entityId)
        : await this.tenancy.assertEquipment(user, entityId);
    const room = await this.prisma.room.findUnique({
      where: { id: item.roomId },
      select: { floor: { select: { buildingId: true } } },
    });
    if (!room)
      throw new BadRequestException('The item is not installed in a room.');
    if (buildingId && buildingId !== room.floor.buildingId)
      throw new BadRequestException(
        'The item does not belong to the selected building.',
      );
    return { buildingId: room.floor.buildingId, entityId };
  }

  private async entities(
    buildingId: string,
    scope: DiagnosisScope,
    entityId?: string,
  ): Promise<Entity[]> {
    const onlyDevice =
      scope === 'device' ? Prisma.sql`AND d."id" = ${entityId}` : Prisma.empty;
    const onlyEquipment =
      scope === 'equipment'
        ? Prisma.sql`AND e."id" = ${entityId}`
        : Prisma.empty;
    const devices =
      scope === 'equipment'
        ? Prisma.empty
        : Prisma.sql`
          SELECT 'DEVICE' AS entity_type, d."id", d."tag", d."name", r."name" AS room, f."name" AS floor, dt."name" AS type_name
          FROM "Device" d JOIN "Room" r ON r."id" = d."roomId" JOIN "Floor" f ON f."id" = r."floorId"
          LEFT JOIN "DeviceType" dt ON dt."id" = d."deviceTypeId"
          WHERE f."buildingId" = ${buildingId} AND d."isActive" = true ${onlyDevice}`;
    const equipment =
      scope === 'device'
        ? Prisma.empty
        : Prisma.sql`
          SELECT 'EQUIPMENT' AS entity_type, e."id", e."tag", e."name", r."name" AS room, f."name" AS floor, et."name" AS type_name
          FROM "Equipment" e JOIN "Room" r ON r."id" = e."roomId" JOIN "Floor" f ON f."id" = r."floorId"
          LEFT JOIN "EquipmentType" et ON et."id" = e."equipmentTypeId"
          WHERE f."buildingId" = ${buildingId} AND e."isActive" = true ${onlyEquipment}`;
    const union =
      scope === 'building'
        ? Prisma.sql`${devices} UNION ALL ${equipment}`
        : scope === 'device'
          ? devices
          : equipment;
    return this.prisma.$queryRaw<
      Entity[]
    >`SELECT * FROM (${union}) x ORDER BY x."tag" NULLS LAST LIMIT 2000`;
  }

  async run(
    user: AuthenticatedUser,
    scope: DiagnosisScope,
    buildingIdInput?: string,
    entityIdInput?: string,
  ): Promise<Diagnosis> {
    const { buildingId, entityId } = await this.resolve(
      user,
      scope,
      buildingIdInput,
      entityIdInput,
    );
    const building = await this.prisma.building.findUnique({
      where: { id: buildingId },
      select: { id: true, name: true },
    });
    const entities = await this.entities(buildingId, scope, entityId);
    const byId = new Map(entities.map((e) => [e.id, e]));
    const entityFilter = entityId
      ? Prisma.sql`AND l."entityId" = ${entityId}`
      : Prisma.empty;

    // Latest value of every parameter, live and predicted (one row each).
    const latest = await this.prisma.$queryRaw<
      {
        entity_id: string;
        entity_type: 'DEVICE' | 'EQUIPMENT';
        parameter_id: string;
        name: string;
        unit: string | null;
        kind: string;
        value: number;
        recorded_at: Date;
      }[]
    >`
      SELECT l."entityId" AS entity_id, l."entityType" AS entity_type, l."parameterId" AS parameter_id, p."name", p."unit",
             l."kind", l."value"::float AS value, l."recordedAt" AS recorded_at
      FROM "LatestValue" l JOIN "Parameter" p ON p."id" = l."parameterId"
      WHERE l."buildingId" = ${buildingId} ${entityFilter}`;

    // Live statistics over the 24 h before each parameter's latest live value.
    const liveStats = await this.prisma.$queryRaw<
      {
        entity_id: string;
        parameter_id: string;
        n: number;
        min: number;
        max: number;
        avg: number;
        sd: number;
        bad: number;
      }[]
    >`
      SELECT l."entityId" AS entity_id, l."parameterId" AS parameter_id, COUNT(*)::int AS n,
             MIN(t."value")::float AS min, MAX(t."value")::float AS max, AVG(t."value")::float AS avg,
             COALESCE(STDDEV_POP(t."value"), 0)::float AS sd,
             COUNT(*) FILTER (WHERE t."quality" IS NOT NULL AND UPPER(t."quality") <> 'GOOD')::int AS bad
      FROM "LatestValue" l
      JOIN "LiveData" t
        ON t."entityId" = l."entityId" AND t."parameterId" = l."parameterId"
       AND t."recordedAt" > l."recordedAt" - interval '24 hours' AND t."recordedAt" <= l."recordedAt"
      WHERE l."buildingId" = ${buildingId} AND l."kind" = 'LIVE' ${entityFilter}
      GROUP BY 1, 2`;

    // Live vs predicted, hour by hour, over the 7 days before the latest live value.
    const deviation = await this.prisma.$queryRaw<
      {
        entity_id: string;
        parameter_id: string;
        hours: number;
        live_sum: number;
        predicted_sum: number;
        live_avg: number;
        predicted_avg: number;
      }[]
    >`
      WITH lv AS (
        SELECT l."entityId" AS entity_id, l."entityType" AS entity_type, l."parameterId" AS parameter_id,
               date_trunc('hour', t."recordedAt") AS hour, AVG(t."value") AS v
        FROM "LatestValue" l
        JOIN "LiveData" t
          ON t."entityId" = l."entityId" AND t."parameterId" = l."parameterId"
         AND t."recordedAt" > l."recordedAt" - interval '7 days' AND t."recordedAt" <= l."recordedAt"
        WHERE l."buildingId" = ${buildingId} AND l."kind" = 'LIVE' ${entityFilter}
        GROUP BY 1, 2, 3, 4
      )
      SELECT lv.entity_id, lv.parameter_id, COUNT(*)::int AS hours,
             SUM(lv.v)::float AS live_sum, SUM(p.v)::float AS predicted_sum,
             AVG(lv.v)::float AS live_avg, AVG(p.v)::float AS predicted_avg
      FROM lv
      JOIN LATERAL (
        SELECT AVG(t."value") AS v FROM "PredictedData" t
        WHERE t."entityId" = lv.entity_id AND t."parameterId" = lv.parameter_id
          AND t."recordedAt" >= lv.hour AND t."recordedAt" < lv.hour + interval '1 hour'
      ) p ON p.v IS NOT NULL
      GROUP BY 1, 2`;

    // Predicted profile (last 30 days of predicted data): consumers and peak hour.
    const predicted = await this.prisma.$queryRaw<
      {
        entity_id: string;
        parameter_id: string;
        name: string;
        unit: string | null;
        avg: number;
        max: number;
        kwh: number | null;
        peak_hour: number | null;
      }[]
    >`
      WITH win AS (
        SELECT l."entityId" AS entity_id, l."entityType" AS entity_type, l."parameterId" AS parameter_id, l."recordedAt" AS last
        FROM "LatestValue" l WHERE l."buildingId" = ${buildingId} AND l."kind" = 'PREDICTED' ${entityFilter}
      ), hourly AS (
        SELECT w.entity_id, w.parameter_id, date_trunc('hour', t."recordedAt") AS hour, AVG(t."value") AS v
        FROM win w
        JOIN "PredictedData" t
          ON t."entityId" = w.entity_id AND t."parameterId" = w.parameter_id
         AND t."recordedAt" > w.last - interval '30 days' AND t."recordedAt" <= w.last
        GROUP BY 1, 2, 3
      )
      SELECT h.entity_id, h.parameter_id, p."name", p."unit", AVG(h.v)::float AS avg, MAX(h.v)::float AS max,
             CASE WHEN LOWER(p."unit") = 'kw' THEN SUM(h.v)::float WHEN LOWER(p."unit") = 'kwh' THEN SUM(h.v)::float ELSE NULL END AS kwh,
             (SELECT EXTRACT(HOUR FROM h2.hour)::int FROM hourly h2 WHERE h2.entity_id = h.entity_id AND h2.parameter_id = h.parameter_id ORDER BY h2.v DESC LIMIT 1) AS peak_hour
      FROM hourly h JOIN "Parameter" p ON p."id" = h.parameter_id
      GROUP BY 1, 2, 3, 4`;

    const mapped = await this.prisma.$queryRaw<{ entity_id: string }[]>`
      SELECT DISTINCT COALESCE(a."deviceId", a."equipmentId") AS entity_id FROM "AssetParameter" a
      WHERE a."isActive" = true AND COALESCE(a."deviceId", a."equipmentId") = ANY(${entities.map((e) => e.id)})`;

    // ------------------------------------------------------------ checks
    const findings: Finding[] = [];
    const now = Date.now();
    const statsKey = (e: string, p: string) => `${e}|${p}`;
    const stats = new Map(
      liveStats.map((s) => [statsKey(s.entity_id, s.parameter_id), s]),
    );
    const devs = new Map(
      deviation.map((d) => [statsKey(d.entity_id, d.parameter_id), d]),
    );
    const liveRows = latest.filter(
      (row) => row.kind === 'LIVE' && byId.has(row.entity_id),
    );
    const predictedRows = latest.filter(
      (row) => row.kind === 'PREDICTED' && byId.has(row.entity_id),
    );
    const withData = new Set(latest.map((row) => row.entity_id));
    const mappedIds = new Set(mapped.map((row) => row.entity_id));

    const base = (row: {
      entity_id: string;
      name: string;
      unit: string | null;
    }) => {
      const entity = byId.get(row.entity_id);
      return {
        entityType: entity?.entity_type,
        entityId: row.entity_id,
        entityTag: entity?.tag ?? entity?.name ?? null,
        room: entity?.room ?? null,
        parameter: row.name,
        unit: row.unit,
      };
    };
    const label = (row: { entity_id: string; name: string }) =>
      `${byId.get(row.entity_id)?.tag ?? byId.get(row.entity_id)?.name ?? 'Item'} · ${row.name}`;
    const fmt = (value: number | null | undefined, unit?: string | null) =>
      value === null || value === undefined || !Number.isFinite(value)
        ? '—'
        : `${Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2)}${unit ? ` ${unit}` : ''}`;

    for (const row of liveRows) {
      const kind = valueKind(row.name, row.unit);
      const key = statsKey(row.entity_id, row.parameter_id);
      const ageHours = (now - new Date(row.recorded_at).getTime()) / 3_600_000;

      if (ageHours > 2) {
        findings.push({
          id: `stale:${key}`,
          severity: ageHours > 24 ? 'critical' : 'warning',
          category: 'STALE_DATA',
          title: `${label(row)}: no new data for ${ageHours > 48 ? `${Math.round(ageHours / 24)} days` : `${Math.round(ageHours)} h`}`,
          detail: `The last live value (${fmt(row.value, row.unit)}) was received at ${new Date(row.recorded_at).toISOString()}.`,
          recommendations: guidanceFor('STALE_DATA', kind),
          ...base(row),
          evidence: {
            lastValue: row.value,
            lastReceived: new Date(row.recorded_at).toISOString(),
            hoursSince: Number(ageHours.toFixed(1)),
          },
        });
      }

      const s = stats.get(key);
      if (
        s &&
        s.n >= 12 &&
        s.sd <= 1e-9 * Math.max(1, Math.abs(s.avg)) &&
        kind !== 'other'
      ) {
        findings.push({
          id: `flat:${key}`,
          severity: 'warning',
          category: 'FLATLINE',
          title: `${label(row)}: value has not changed in 24 h`,
          detail: `${s.n} readings, all ${fmt(s.avg, row.unit)}.`,
          recommendations: guidanceFor('FLATLINE', kind),
          ...base(row),
          evidence: { readings: s.n, value: s.avg },
        });
      }
      if (
        s &&
        s.min < 0 &&
        (kind === 'power' || kind === 'energy' || kind === 'flow')
      ) {
        findings.push({
          id: `neg:${key}`,
          severity: 'warning',
          category: 'NEGATIVE_VALUE',
          title: `${label(row)}: negative values`,
          detail: `Minimum in the last 24 h was ${fmt(s.min, row.unit)}.`,
          recommendations: guidanceFor('NEGATIVE_VALUE', kind),
          ...base(row),
          evidence: { min: s.min },
        });
      }
      if (s && kind === 'temperature' && (s.max > 70 || s.min < -30)) {
        findings.push({
          id: `range:${key}`,
          severity: 'warning',
          category: 'OUT_OF_RANGE',
          title: `${label(row)}: implausible temperature`,
          detail: `Range in the last 24 h: ${fmt(s.min, row.unit)} to ${fmt(s.max, row.unit)}.`,
          recommendations: guidanceFor('OUT_OF_RANGE', kind),
          ...base(row),
          evidence: { min: s.min, max: s.max },
        });
      }
      if (s && kind === 'efficiency' && s.avg > 0 && s.avg < 2) {
        findings.push({
          id: `cop:${key}`,
          severity: s.avg < 1.5 ? 'critical' : 'warning',
          category: 'LOW_EFFICIENCY',
          title: `${label(row)}: low efficiency (${fmt(s.avg)})`,
          detail: `Average over the last 24 h is ${fmt(s.avg)}; a healthy cooling unit typically runs above 2.5.`,
          recommendations: guidanceFor('LOW_EFFICIENCY', kind),
          ...base(row),
          evidence: { average: s.avg },
        });
      }
      if (s && s.bad > 0) {
        findings.push({
          id: `dq:${key}`,
          severity: s.bad / s.n > 0.5 ? 'warning' : 'info',
          category: 'DATA_QUALITY',
          title: `${label(row)}: ${s.bad} reading(s) flagged by the source`,
          detail: `${s.bad} of ${s.n} readings in the last 24 h are not marked GOOD.`,
          recommendations: guidanceFor('DATA_QUALITY', kind),
          ...base(row),
          evidence: { flagged: s.bad, readings: s.n },
        });
      }

      const d = devs.get(key);
      if (d && d.hours >= 3 && Math.abs(d.predicted_sum) > 1e-6) {
        const bias =
          ((d.live_sum - d.predicted_sum) / Math.abs(d.predicted_sum)) * 100;
        if (Math.abs(bias) >= 25) {
          const above = bias > 0;
          findings.push({
            id: `dev:${key}`,
            severity: Math.abs(bias) >= 50 ? 'critical' : 'warning',
            category: above ? 'ABOVE_PREDICTED' : 'BELOW_PREDICTED',
            title: `${label(row)}: ${Math.abs(bias).toFixed(0)}% ${above ? 'above' : 'below'} prediction`,
            detail: `Over ${d.hours} hours with both values, live averaged ${fmt(d.live_avg, row.unit)} against ${fmt(d.predicted_avg, row.unit)} predicted.`,
            recommendations: guidanceFor(
              above ? 'ABOVE_PREDICTED' : 'BELOW_PREDICTED',
              kind,
            ),
            ...base(row),
            evidence: {
              hours: d.hours,
              liveAverage: d.live_avg,
              predictedAverage: d.predicted_avg,
              deviationPercent: Number(bias.toFixed(1)),
            },
          });
        }
      }
    }

    // Items with predicted values but no live feed.
    const liveIds = new Set(liveRows.map((row) => row.entity_id));
    const predictedOnly = [
      ...new Set(predictedRows.map((row) => row.entity_id)),
    ].filter((id) => !liveIds.has(id));
    if (predictedOnly.length) {
      const sample = predictedOnly
        .slice(0, 8)
        .map((id) => byId.get(id)?.tag ?? byId.get(id)?.name ?? id);
      findings.push({
        id: 'no-live',
        severity: 'info',
        category: 'NO_LIVE_DATA',
        title:
          scope === 'building'
            ? `${predictedOnly.length} of ${entities.length} items have predicted values but no live data`
            : 'No live data — only predicted (model) values are available',
        detail:
          scope === 'building'
            ? `For example: ${sample.join(', ')}${predictedOnly.length > sample.length ? ' …' : ''}.`
            : 'Live-versus-predicted checks will run once the BMS feed sends this item.',
        recommendations: guidanceFor('NO_LIVE_DATA'),
        ...(scope !== 'building'
          ? {
              entityType: byId.get(predictedOnly[0])?.entity_type,
              entityId: predictedOnly[0],
              entityTag: sample[0],
            }
          : {}),
        evidence: { items: predictedOnly.length },
      });
    }

    const unmapped = entities.filter(
      (e) => !withData.has(e.id) && !mappedIds.has(e.id),
    );
    if (unmapped.length) {
      findings.push({
        id: 'unmapped',
        severity: 'info',
        category: 'NOT_MAPPED',
        title:
          scope === 'building'
            ? `${unmapped.length} item(s) have no parameters and no data`
            : 'No parameters or readings for this item',
        detail:
          scope === 'building'
            ? `For example: ${unmapped
                .slice(0, 8)
                .map((e) => e.tag ?? e.name)
                .join(', ')}.`
            : 'Nothing can be checked until parameters are mapped or data is imported.',
        recommendations: guidanceFor('NOT_MAPPED'),
        evidence: { items: unmapped.length },
      });
    }

    // ------------------------------------------------------------ insights
    const insights: Diagnosis['insights'] = [];
    const energyRows = predicted.filter(
      (row) => row.kwh !== null && byId.has(row.entity_id),
    );
    if (scope === 'building' && energyRows.length) {
      const perEntity = new Map<string, number>();
      for (const row of energyRows)
        perEntity.set(
          row.entity_id,
          (perEntity.get(row.entity_id) ?? 0) + (row.kwh ?? 0),
        );
      const top = [...perEntity.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5);
      const total = [...perEntity.values()].reduce((sum, v) => sum + v, 0);
      for (const [id, kwh] of top) {
        const entity = byId.get(id);
        insights.push({
          label: `Large consumer: ${entity?.tag ?? entity?.name ?? id}`,
          value: `${kwh.toFixed(0)} kWh`,
          detail: `${total > 0 ? ((kwh / total) * 100).toFixed(0) : '—'}% of predicted energy (last 30 days of model data)${entity?.room ? ` · ${entity.room}` : ''}`,
        });
      }
    }
    for (const row of predicted
      .filter((r) => byId.has(r.entity_id))
      .slice(0, scope === 'building' ? 0 : 12)) {
      insights.push({
        label: `${row.name} (predicted)`,
        value: `${fmt(row.avg, row.unit)} avg · ${fmt(row.max, row.unit)} max`,
        detail:
          row.peak_hour !== null
            ? `Peak around ${String(row.peak_hour).padStart(2, '0')}:00${row.kwh !== null ? ` · ${row.kwh.toFixed(0)} kWh in 30 days` : ''}`
            : undefined,
      });
    }
    for (const row of liveRows.slice(0, scope === 'building' ? 0 : 12)) {
      const s = stats.get(statsKey(row.entity_id, row.parameter_id));
      insights.push({
        label: `${row.name} (live)`,
        value: fmt(row.value, row.unit),
        detail: s
          ? `24 h: ${fmt(s.min)} – ${fmt(s.max)} · avg ${fmt(s.avg)}`
          : undefined,
      });
    }

    // ------------------------------------------------------------ summary
    const order: Record<FindingSeverity, number> = {
      critical: 0,
      warning: 1,
      info: 2,
    };
    findings.sort((a, b) => order[a.severity] - order[b.severity]);
    const count = (severity: FindingSeverity) =>
      findings.filter((f) => f.severity === severity).length;
    const critical = count('critical');
    const warning = count('warning');
    const healthScore = Math.max(
      0,
      Math.min(100, 100 - critical * 15 - warning * 5),
    );

    const target =
      scope === 'building'
        ? { type: scope, id: buildingId, label: building?.name ?? 'Building' }
        : {
            type: scope,
            id: entityId!,
            label: entities[0]?.tag ?? entities[0]?.name ?? 'Item',
            room: entities[0]?.room,
            floor: entities[0]?.floor,
            typeName: entities[0]?.type_name,
          };

    return {
      scope,
      buildingId,
      target,
      generatedAt: new Date().toISOString(),
      healthScore,
      status: critical ? 'critical' : warning ? 'attention' : 'good',
      counts: {
        critical,
        warning,
        info: count('info'),
        assets: entities.length,
        parameters: new Set(
          latest.map((row) => statsKey(row.entity_id, row.parameter_id)),
        ).size,
        liveParameters: liveRows.length,
      },
      findings: findings.slice(0, MAX_FINDINGS),
      insights,
    };
  }
}
