import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser as JwtPayload } from '../auth/interfaces/authenticated-user.interface';

type DashboardQuery = {
  buildingId: string;
  from?: string;
  to?: string;
};

const POWER_UNITS = new Set(['kw', 'kilowatt', 'kilowatts']);
/** At most about this many trend points, whatever the period. */
const MAX_TREND_POINTS = 400;

/**
 * Reading statistics for the dashboard (live + predicted).
 *
 * Everything is aggregated in PostgreSQL: a year of hourly model data is close
 * to a million rows, which used to be loaded into memory row by row (slow and
 * memory hungry). The response shape is unchanged; the trend is now bucketed
 * (hour / day / week / month) so it never has more than ~400 points.
 */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  async getDashboard(query: DashboardQuery, user: JwtPayload) {
    const buildingId = query.buildingId?.trim();
    if (!buildingId) {
      throw new BadRequestException('buildingId is required.');
    }

    const from = this.parseDate(query.from, 'from');
    const to = this.parseDate(query.to, 'to');
    if (from && to && from > to) {
      throw new BadRequestException(
        'from must be earlier than or equal to to.',
      );
    }

    // Keep the organization boundary on the server. Never trust a buildingId
    // supplied by the frontend without checking ownership.
    // Organization, support-access lock and (for users) building assignment.
    await this.tenancy.assertBuilding(user as any, buildingId);
    const building = await this.prisma.building.findUnique({
      where: { id: buildingId },
      select: {
        id: true,
        name: true,
        timezone: true,
        grossFloorArea: true,
        netFloorArea: true,
        organizationId: true,
        organization: { select: { id: true, name: true } },
      },
    });

    if (!building) {
      throw new NotFoundException('Building not found.');
    }

    const time = Prisma.sql`${from ? Prisma.sql`AND t."recordedAt" >= ${from}` : Prisma.empty} ${to ? Prisma.sql`AND t."recordedAt" <= ${to}` : Prisma.empty}`;
    // Both tables, same columns; the (buildingId, recordedAt) indexes serve the filter.
    const readings = Prisma.sql`(
      SELECT t."entityType"::text AS "entityType", t."entityId", t."deviceId", t."equipmentId", t."parameterId",
             t."recordedAt", t."value", t."quality", t."source"::text AS "source"
      FROM "LiveData" t WHERE t."buildingId" = ${buildingId} ${time}
      UNION ALL
      SELECT t."entityType"::text, t."entityId", t."deviceId", t."equipmentId", t."parameterId",
             t."recordedAt", t."value", NULL::text, t."source"::text
      FROM "PredictedData" t WHERE t."buildingId" = ${buildingId} ${time}
    )`;

    // ---- totals --------------------------------------------------------------
    const [totals] = await this.prisma.$queryRaw<
      {
        readings: number;
        first: Date | null;
        last: Date | null;
        noQuality: number;
        sources: Record<string, number>;
      }[]
    >`
      SELECT COUNT(*)::int AS readings,
             MIN(r."recordedAt") AS first, MAX(r."recordedAt") AS last,
             COUNT(*) FILTER (WHERE r."quality" IS NULL)::int AS "noQuality",
             json_build_object(
               'API', COUNT(*) FILTER (WHERE r."source" = 'API'),
               'DIGITAL_TWIN', COUNT(*) FILTER (WHERE r."source" = 'DIGITAL_TWIN'),
               'DIGITAL_DELIVERY', COUNT(*) FILTER (WHERE r."source" = 'DIGITAL_DELIVERY'),
               'IMPORT', COUNT(*) FILTER (WHERE r."source" = 'IMPORT'),
               'MANUAL', COUNT(*) FILTER (WHERE r."source" = 'MANUAL')
             ) AS sources
      FROM ${readings} r`;

    const first = totals?.first ? new Date(totals.first) : null;
    const last = totals?.last ? new Date(totals.last) : null;
    const spanHours =
      first && last ? (last.getTime() - first.getTime()) / 3_600_000 : 0;
    const bucket =
      spanHours <= MAX_TREND_POINTS
        ? 'hour'
        : spanHours / 24 <= MAX_TREND_POINTS
          ? 'day'
          : spanHours / 168 <= MAX_TREND_POINTS
            ? 'week'
            : 'month';

    // Latest value per item + parameter: from LatestValue (one row each) when the
    // whole history is asked for, otherwise from the readings in the period.
    const latestSource =
      from || to
        ? Prisma.sql`SELECT DISTINCT ON (r."entityId", r."parameterId") r.*
            FROM ${readings} r
            ORDER BY r."entityId", r."parameterId", r."recordedAt" DESC`
        : Prisma.sql`SELECT DISTINCT ON (v."entityId", v."parameterId")
              v."entityType"::text AS "entityType", v."entityId", v."deviceId", v."equipmentId", v."parameterId",
              v."recordedAt", v."value", v."quality", v."source"::text AS "source"
            FROM "LatestValue" v WHERE v."buildingId" = ${buildingId}
            ORDER BY v."entityId", v."parameterId", v."recordedAt" DESC`;

    const [trendRows, parameterRows, latestRows] = await Promise.all([
      // ---- trend: average per parameter per bucket ----------------------------
      this.prisma.$queryRaw<
        {
          bucket: Date;
          parameterId: string;
          name: string;
          unit: string | null;
          value: number;
          count: number;
        }[]
      >`
          SELECT date_trunc(${bucket}::text, r."recordedAt") AS bucket, r."parameterId",
                 p."name", p."unit", AVG(r."value")::float AS value, COUNT(*)::int AS count
          FROM ${readings} r JOIN "Parameter" p ON p."id" = r."parameterId"
          GROUP BY 1, 2, 3, 4
          ORDER BY 1`,
      // ---- per parameter --------------------------------------------------------
      this.prisma.$queryRaw<
        {
          parameterId: string;
          name: string;
          unit: string | null;
          readingCount: number;
          min: number;
          max: number;
          latestAt: Date;
        }[]
      >`
          SELECT r."parameterId", p."name", p."unit", COUNT(*)::int AS "readingCount",
                 MIN(r."value")::float AS min, MAX(r."value")::float AS max,
                 MAX(r."recordedAt") AS "latestAt"
          FROM ${readings} r JOIN "Parameter" p ON p."id" = r."parameterId"
          GROUP BY 1, 2, 3
          ORDER BY p."name"`,
      // ---- latest value per item + parameter -----------------------------------
      this.prisma.$queryRaw<
        {
          entityType: string;
          entityId: string;
          deviceId: string | null;
          equipmentId: string | null;
          parameterId: string;
          parameter: string;
          unit: string | null;
          value: number;
          quality: string | null;
          source: string;
          recordedAt: Date;
          tag: string | null;
          entityName: string | null;
          room: string | null;
          floor: string | null;
        }[]
      >`
          SELECT l.*, p."name" AS parameter, p."unit",
                 COALESCE(d."tag", e."tag") AS tag, COALESCE(d."name", e."name") AS "entityName",
                 rm."name" AS room, f."name" AS floor
          FROM (${latestSource}) l
          JOIN "Parameter" p ON p."id" = l."parameterId"
          LEFT JOIN "Device" d ON d."id" = l."deviceId"
          LEFT JOIN "Equipment" e ON e."id" = l."equipmentId"
          LEFT JOIN "Room" rm ON rm."id" = COALESCE(d."roomId", e."roomId")
          LEFT JOIN "Floor" f ON f."id" = rm."floorId"`,
    ]);

    // ---- shape (same as before) ----------------------------------------------
    const trendMap = new Map<
      string,
      {
        timestamp: string;
        readings: number;
        parameters: {
          parameterId: string;
          name: string;
          unit: string | null;
          value: number;
          sampleCount: number;
        }[];
      }
    >();
    for (const row of trendRows) {
      const timestamp = new Date(row.bucket).toISOString();
      const point = trendMap.get(timestamp) ?? {
        timestamp,
        readings: 0,
        parameters: [],
      };
      point.readings += row.count;
      point.parameters.push({
        parameterId: row.parameterId,
        name: row.name,
        unit: row.unit,
        value: Number(Number(row.value).toFixed(4)),
        sampleCount: row.count,
      });
      trendMap.set(timestamp, point);
    }

    const entityLatest = latestRows
      .map((row) => ({
        entityType: row.entityType,
        entityId: row.deviceId ?? row.equipmentId,
        entityTag: row.tag,
        entityName: row.entityName,
        room: row.room,
        floor: row.floor,
        parameterId: row.parameterId,
        parameter: row.parameter,
        value: Number(row.value),
        unit: row.unit,
        quality: row.quality,
        source: row.source,
        recordedAt: new Date(row.recordedAt).toISOString(),
      }))
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    const latestPowerReadings = entityLatest
      .filter((reading) =>
        POWER_UNITS.has((reading.unit ?? '').trim().toLowerCase()),
      )
      .map(({ quality: _q, source: _s, ...rest }) => rest);

    const deviceCount = new Set(
      entityLatest
        .filter((r) => r.entityType === 'DEVICE')
        .map((r) => r.entityId),
    ).size;
    const equipmentCount = new Set(
      entityLatest
        .filter((r) => r.entityType === 'EQUIPMENT')
        .map((r) => r.entityId),
    ).size;
    // Newest value of each parameter (any item).
    const latestByParameter = new Map<string, { value: number; at: string }>();
    for (const r of entityLatest) {
      const current = latestByParameter.get(r.parameterId);
      if (!current || r.recordedAt > current.at)
        latestByParameter.set(r.parameterId, {
          value: r.value,
          at: r.recordedAt,
        });
    }
    const latestTimestamp = last?.toISOString() ?? null;
    return {
      building: {
        id: building.id,
        name: building.name,
        timezone: building.timezone,
        grossFloorArea: building.grossFloorArea,
        netFloorArea: building.netFloorArea,
        organization: building.organization,
      },
      period: {
        from: from?.toISOString() ?? first?.toISOString() ?? null,
        to: to?.toISOString() ?? latestTimestamp,
        appliedFrom: from?.toISOString() ?? null,
        appliedTo: to?.toISOString() ?? null,
        trendBucket: bucket,
      },
      summary: {
        readingCount: totals?.readings ?? 0,
        deviceCount,
        equipmentCount,
        parameterCount: parameterRows.length,
        latestReadingAt: latestTimestamp,
        // The data contains power readings (kW), not a validated energy
        // counter (kWh). Energy totals are on the Energy pages.
        energyConsumptionKwh: null,
        energyConsumptionUnavailableReason:
          'No validated kWh counter or integration interval is available in the current dataset.',
        currentPowerKw: null,
        currentPowerUnavailableReason:
          'A total cannot be calculated safely until device/equipment meter overlap is defined.',
        energyCost: null,
        energyCostUnavailableReason:
          'Energy cost is shown on Energy → Bills & Benchmarks (tariffs under Utility Data).',
        renewableSharePercent: null,
        renewableShareUnavailableReason:
          'No renewable generation and total-energy measurements are available.',
        emissionsKgCo2e: null,
        emissionsUnavailableReason: 'Carbon is shown on the Carbon page.',
      },
      trends: {
        // Average per parameter per bucket (hour / day / week / month by period length).
        series: [...trendMap.values()],
      },
      parameters: parameterRows.map((row) => ({
        parameterId: row.parameterId,
        name: row.name,
        unit: row.unit,
        readingCount: row.readingCount,
        min: Number(row.min),
        max: Number(row.max),
        latestValue:
          latestByParameter.get(row.parameterId)?.value ?? Number(row.max),
        latestAt:
          latestByParameter.get(row.parameterId)?.at ??
          new Date(row.latestAt).toISOString(),
      })),
      latestPowerReadings,
      latestReadings: entityLatest,
      equipment: {
        count: equipmentCount,
        latestReadings: entityLatest.filter(
          (item) => item.entityType === 'EQUIPMENT',
        ),
      },
      devices: {
        count: deviceCount,
        latestReadings: entityLatest.filter(
          (item) => item.entityType === 'DEVICE',
        ),
      },
      alerts: {
        items: [],
        unavailableReason: 'Alerts are on the Alerts page.',
      },
      environmentalImpact: {
        emissionsKgCo2e: null,
        unavailableReason: 'Carbon is shown on the Carbon page.',
      },
      dataQuality: {
        readingsWithoutQuality: totals?.noQuality ?? 0,
        sourceCounts: Object.fromEntries(
          Object.entries(totals?.sources ?? {}).filter(
            ([, count]) => Number(count) > 0,
          ),
        ),
        note: 'Only stored readings are returned. No missing timestamps or values are generated.',
      },
    };
  }

  private parseDate(
    value: string | undefined,
    field: string,
  ): Date | undefined {
    if (value === undefined || value.trim() === '') return undefined;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(
        `${field} must be a valid ISO-8601 date/time.`,
      );
    }
    return date;
  }
}
