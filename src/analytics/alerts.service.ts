import { BadRequestException, Injectable } from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import {
  ALL_READINGS,
  LIVE_SOURCES,
  PREDICTED_SOURCES,
} from '../readings/reading-tables';

export type AlertSeverity = 'critical' | 'warning' | 'info';

export type AlertItem = {
  id: string;
  type: 'DEVIATION' | 'DATA_QUALITY' | 'NO_LIVE_DATA' | 'STALE_LIVE_DATA';
  severity: AlertSeverity;
  title: string;
  message: string;
  entityType?: 'DEVICE' | 'EQUIPMENT';
  entityId?: string;
  entityTag?: string | null;
  room?: string | null;
  floor?: string | null;
  parameter?: string | null;
  unit?: string | null;
  recordedAt?: string | null;
  liveValue?: number | null;
  predictedValue?: number | null;
  deviationPercent?: number | null;
};

/**
 * Alerts are computed on request (no alert table yet):
 *
 * 1. DEVIATION — for every device/equipment parameter, hourly live readings
 *    (sources API / DIGITAL_DELIVERY) are compared with predicted readings
 *    (IMPORT / MANUAL / DIGITAL_TWIN) for the same hour. |live − predicted| /
 *    |predicted| ≥ warning% → warning, ≥ critical% → critical.
 * 2. DATA_QUALITY — readings whose quality flag is not GOOD.
 * 3. NO_LIVE_DATA / STALE_LIVE_DATA — live feed missing or older than 24 h.
 *
 * Thresholds are request parameters for now; they become per-building settings
 * when the alert rules are defined.
 */
@Injectable()
export class AlertsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  async list(
    user: AuthenticatedUser,
    buildingId: string,
    options: { warning?: number; critical?: number; limit?: number } = {},
  ) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);

    const warning =
      Number.isFinite(options.warning) && options.warning! > 0
        ? options.warning!
        : 20;
    const critical =
      Number.isFinite(options.critical) && options.critical! > warning
        ? options.critical!
        : Math.max(40, warning * 2);
    const limit = Math.min(Math.max(options.limit ?? 200, 1), 1000);

    const inBuilding = Prisma.sql`
      JOIN "Room" r ON r."id" = COALESCE(d."roomId", e."roomId")
      JOIN "Floor" f ON f."id" = r."floorId"
      WHERE f."buildingId" = ${buildingId}`;

    const deviations = await this.prisma.$queryRaw<
      {
        entity_type: 'DEVICE' | 'EQUIPMENT';
        entity_id: string;
        tag: string | null;
        room: string | null;
        floor: string | null;
        parameter: string;
        unit: string | null;
        hour: Date;
        live: number;
        predicted: number;
        deviation: number;
      }[]
    >`
      WITH hourly AS (
        SELECT t."entityType" AS entity_type,
               t."entityId" AS entity_id,
               t."parameterId" AS parameter_id,
               date_trunc('hour', t."recordedAt") AS hour,
               t."kind" AS kind,
               AVG(t."value") AS value,
               MAX(COALESCE(d."tag", e."tag")) AS tag,
               MAX(r."name") AS room,
               MAX(f."name") AS floor
        FROM ${ALL_READINGS} t
        LEFT JOIN "Device" d ON d."id" = t."deviceId"
        LEFT JOIN "Equipment" e ON e."id" = t."equipmentId"
        ${inBuilding}
        GROUP BY 1, 2, 3, 4, 5
      )
      SELECT l.entity_type, l.entity_id, l.tag, l.room, l.floor,
             p2."name" AS parameter, p2."unit" AS unit, l.hour,
             l.value::float AS live, p.value::float AS predicted,
             (ABS(l.value - p.value) / GREATEST(ABS(p.value), 0.001) * 100)::float AS deviation
      FROM hourly l
      JOIN hourly p ON p.entity_id = l.entity_id AND p.parameter_id = l.parameter_id
                   AND p.hour = l.hour AND p.kind = 'PREDICTED'
      JOIN "Parameter" p2 ON p2."id" = l.parameter_id
      WHERE l.kind = 'LIVE'
        AND ABS(l.value - p.value) / GREATEST(ABS(p.value), 0.001) * 100 >= ${warning}
      ORDER BY l.hour DESC
      LIMIT ${limit}`;

    const quality = await this.prisma.$queryRaw<
      {
        entity_type: 'DEVICE' | 'EQUIPMENT';
        entity_id: string;
        tag: string | null;
        room: string | null;
        parameter: string;
        quality: string;
        count: number;
        latest: Date;
      }[]
    >`
      SELECT t."entityType" AS entity_type, t."entityId" AS entity_id,
             MAX(COALESCE(d."tag", e."tag")) AS tag, MAX(r."name") AS room, p."name" AS parameter,
             t."quality" AS quality, COUNT(*)::int AS count, MAX(t."recordedAt") AS latest
      FROM "LiveData" t
      LEFT JOIN "Device" d ON d."id" = t."deviceId"
      LEFT JOIN "Equipment" e ON e."id" = t."equipmentId"
      JOIN "Parameter" p ON p."id" = t."parameterId"
      ${inBuilding}
        AND t."quality" IS NOT NULL AND UPPER(t."quality") <> 'GOOD'
      GROUP BY 1, 2, 5, 6
      ORDER BY latest DESC
      LIMIT 100`;

    const [live] = await this.prisma.$queryRaw<
      { count: number; latest: Date | null; predicted: number }[]
    >`
      SELECT (SELECT COUNT(*) FROM (SELECT 1 FROM "LiveData" t WHERE t."buildingId" = ${buildingId} LIMIT 1000000) x)::int AS count,
             (SELECT MAX(t."recordedAt") FROM "LiveData" t WHERE t."buildingId" = ${buildingId}) AS latest,
             (SELECT COUNT(*) FROM (SELECT 1 FROM "PredictedData" t WHERE t."buildingId" = ${buildingId} LIMIT 1000000) x)::int AS predicted`;

    const items: AlertItem[] = [];

    if (!live?.count) {
      items.push({
        id: 'no-live-data',
        type: 'NO_LIVE_DATA',
        severity: 'info',
        title: 'Live data not connected',
        message:
          'No live (BMS) readings have been received for this building yet, so predicted-vs-live comparisons cannot run. Alerts will appear here automatically once live data arrives.',
      });
    } else if (
      live.latest &&
      Date.now() - new Date(live.latest).getTime() > 24 * 3_600_000
    ) {
      items.push({
        id: 'stale-live-data',
        type: 'STALE_LIVE_DATA',
        severity: 'warning',
        title: 'Live data is out of date',
        message: `The latest live reading was received at ${new Date(live.latest).toISOString()}.`,
        recordedAt: new Date(live.latest).toISOString(),
      });
    }

    for (const row of deviations) {
      const severity: AlertSeverity =
        row.deviation >= critical ? 'critical' : 'warning';
      const direction = row.live > row.predicted ? 'above' : 'below';
      items.push({
        id: `dev:${row.entity_id}:${row.parameter}:${new Date(row.hour).toISOString()}`,
        type: 'DEVIATION',
        severity,
        title: `${row.tag ?? 'Unknown'} · ${row.parameter} ${direction} prediction`,
        message: `Live ${row.live.toFixed(2)} ${row.unit ?? ''} vs predicted ${row.predicted.toFixed(2)} ${row.unit ?? ''} (${row.deviation.toFixed(1)}% ${direction}).`,
        entityType: row.entity_type,
        entityId: row.entity_id,
        entityTag: row.tag,
        room: row.room,
        floor: row.floor,
        parameter: row.parameter,
        unit: row.unit,
        recordedAt: new Date(row.hour).toISOString(),
        liveValue: Number(row.live.toFixed(3)),
        predictedValue: Number(row.predicted.toFixed(3)),
        deviationPercent: Number(row.deviation.toFixed(1)),
      });
    }

    for (const row of quality) {
      items.push({
        id: `dq:${row.entity_id}:${row.parameter}:${row.quality}`,
        type: 'DATA_QUALITY',
        severity: 'warning',
        title: `${row.tag ?? 'Unknown'} · ${row.parameter} readings flagged ${row.quality}`,
        message: `${row.count} reading(s) with quality "${row.quality}". Latest at ${new Date(row.latest).toISOString()}.`,
        entityType: row.entity_type,
        entityId: row.entity_id,
        entityTag: row.tag,
        room: row.room,
        parameter: row.parameter,
        recordedAt: new Date(row.latest).toISOString(),
      });
    }

    const count = (severity: AlertSeverity) =>
      items.filter((item) => item.severity === severity).length;

    return {
      buildingId,
      thresholds: { warningPercent: warning, criticalPercent: critical },
      sources: { live: LIVE_SOURCES, predicted: PREDICTED_SOURCES },
      summary: {
        total: items.length,
        critical: count('critical'),
        warning: count('warning'),
        info: count('info'),
        liveReadings: live?.count ?? 0,
        predictedReadings: live?.predicted ?? 0,
        latestLiveAt: live?.latest ?? null,
      },
      items,
    };
  }
}
