import { BadRequestException, Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ENERGY_PARAMETER_FILTER, EnergyService, toUtc, validZone } from '../analytics/energy.service';
import { resourceFilter, type ResourceDef } from '../resource-types/resource-type.util';
import { Prisma } from '../generated/prisma/client';
import { AlertsService } from '../analytics/alerts.service';

@Injectable()
export class DashboardOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly energy: EnergyService,
    private readonly alerts: AlertsService,
  ) {}

  /**
   * span: 'all' = everything up to now (default); 'year' = one calendar year
   * (1 Jan – 31 Dec, building time zone), the current year unless `year` is given.
   * The energy series is monthly in both cases.
   */
  async overview(user: AuthenticatedUser, buildingId: string, span?: string, yearInput?: string, monthInput?: string) {
    if (!buildingId) throw new BadRequestException('buildingId is required.');
    await this.tenancy.assertBuilding(user, buildingId);

    const inBuilding = {
      room: { floor: { buildingId, isActive: true }, isActive: true },
    };

    const [
      building,
      floors,
      rooms,
      devices,
      equipment,
      sensors,
      lighting,
      readingStats,
    ] = await Promise.all([
      this.prisma.building.findUniqueOrThrow({
        where: { id: buildingId },
        select: {
          id: true,
          name: true,
          description: true,
          buildingType: true,
          grossFloorArea: true,
          netFloorArea: true,
          timezone: true,
          organization: { select: { id: true, name: true } },
        },
      }),
      this.prisma.floor.findMany({
        where: { buildingId, isActive: true },
        orderBy: { floorNumber: 'asc' },
        select: {
          id: true,
          name: true,
          floorNumber: true,
          planImagePath: true,
          _count: { select: { rooms: { where: { isActive: true } } } },
          rooms: {
            where: { isActive: true },
            select: {
              polygon: true,
              _count: {
                select: {
                  devices: { where: { isActive: true } },
                  equipment: { where: { isActive: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.room.count({
        where: { floor: { buildingId, isActive: true }, isActive: true },
      }),
      this.prisma.device.count({ where: { ...inBuilding, isActive: true } }),
      this.prisma.equipment.count({ where: { ...inBuilding, isActive: true } }),
      this.prisma.sensor.count({ where: inBuilding }),
      this.prisma.lightingInstallation.aggregate({
        where: inBuilding,
        _sum: { quantity: true },
        _count: true,
      }),
      Promise.all([
        this.prisma.liveData.aggregate({
          where: { buildingId },
          _count: true,
          _max: { recordedAt: true },
          _min: { recordedAt: true },
        }),
        this.prisma.predictedData.aggregate({
          where: { buildingId },
          _count: true,
          _max: { recordedAt: true },
          _min: { recordedAt: true },
        }),
      ]).then(([live, predicted]) => ({
        _count: live._count + predicted._count,
        _min: {
          recordedAt:
            [live._min.recordedAt, predicted._min.recordedAt]
              .filter(Boolean)
              .sort((x, y) => x!.getTime() - y!.getTime())[0] ?? null,
        },
        _max: {
          recordedAt:
            [live._max.recordedAt, predicted._max.recordedAt]
              .filter(Boolean)
              .sort((x, y) => y!.getTime() - x!.getTime())[0] ?? null,
        },
      })),
    ]);

    // Spans: 'all' till date and 'year' (running totals per month), 'month' (one value per day)
    // and 'today' (one value per hour), all in the building's own time.
    const kind = span === 'year' || span === 'month' || span === 'today' ? span : 'all';
    const cal = await this.calendarYear(buildingId, yearInput);
    const zone = validZone(building.timezone || 'Asia/Dubai');
    const todayKey = (() => {
      try {
        return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      } catch {
        return new Date().toISOString().slice(0, 10);
      }
    })();
    const monthAsked = Number(monthInput);
    const month = Number.isInteger(monthAsked) && monthAsked >= 1 && monthAsked <= 12 ? monthAsked : Number(todayKey.slice(5, 7));
    const monthFrom = `${cal.year}-${String(month).padStart(2, '0')}-01`;
    const monthTo = new Date(Date.UTC(cal.year, month, 0)).toISOString().slice(0, 10);
    const [energy, alerts] = await Promise.all([
      kind === 'year'
        ? this.energy.summary(user, buildingId, 'cumulative', cal.from, cal.to, 'month')
        : kind === 'month'
          ? this.energy.summary(user, buildingId, 'custom', monthFrom, monthTo, 'day')
          : kind === 'today'
            ? this.energy.summary(user, buildingId, 'custom', todayKey, todayKey, 'hour')
            : this.energy.summary(user, buildingId, 'cumulative', undefined, undefined, 'month'),
      this.alerts.list(user, buildingId, { limit: 5 }),
    ]);
    const completeness = await this.completeness(buildingId, zone, energy.window ? new Date(energy.window.from) : null, energy.window ? new Date(energy.window.to) : null);

    return {
      building,
      counts: {
        floors: floors.length,
        rooms,
        devices,
        equipment,
        sensors,
        lightingFixtures: lighting._sum.quantity ?? 0,
        lightingInstallations: lighting._count,
      },
      floors: floors.map((floor) => ({
        id: floor.id,
        name: floor.name,
        floorNumber: floor.floorNumber,
        hasPlanImage: Boolean(floor.planImagePath),
        rooms: floor._count.rooms,
        mappedRooms: floor.rooms.filter(
          (room) =>
            Array.isArray(room.polygon) &&
            (room.polygon as unknown[]).length > 2,
        ).length,
        devices: floor.rooms.reduce(
          (sum, room) => sum + room._count.devices,
          0,
        ),
        equipment: floor.rooms.reduce(
          (sum, room) => sum + room._count.equipment,
          0,
        ),
      })),
      data: {
        readings: readingStats._count,
        firstAt: readingStats._min.recordedAt,
        latestAt: readingStats._max.recordedAt,
        live: energy.live,
      },
      energy: {
        available: energy.available,
        reason: (energy as any).reason ?? null,
        dataRange: energy.dataRange,
        totals: energy.totals,
        annual: energy.annual,
        peakDemandKw: energy.peakDemandKw,
        topEndUses: energy.endUses.slice(0, 5),
        series: energy.series,
        detail: (energy as any).detail ?? null,
        window: energy.window,
        latest: (energy as any).latest ?? null,
        span: kind,
        year: kind === 'year' || kind === 'month' ? cal.year : null,
        month: kind === 'month' ? month : null,
        period: energy.period,
      },
      completeness,
      weather: energy.weather,
      alerts: { summary: alerts.summary, latest: alerts.items.slice(0, 5) },
    };
  }

  /**
   * How complete the data is in the window (local wall times): for each stream, the hours
   * that have at least one value against the hours there should be (live and weather:
   * only up to now).
   */
  private async completeness(buildingId: string, zone: string, fromWall: Date | null, toWall: Date | null) {
    if (!fromWall || !toWall) return [];
    const from = toUtc(fromWall, zone);
    const end = toUtc(toWall, zone);
    const now = new Date();
    const hours = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 3_600_000));
    const nowEnd = end < now ? end : now;
    const count = async (sql: Prisma.Sql) => {
      try {
        const [row] = await this.prisma.$queryRaw<{ n: number }[]>(sql);
        return Number(row?.n ?? 0);
      } catch {
        return 0;
      }
    };
    const building = await this.prisma.building.findUnique({ where: { id: buildingId }, select: { organizationId: true } });
    const station =
      (await this.prisma.weatherStation.findFirst({ where: { buildingId, isActive: true }, select: { id: true } })) ??
      (building ? await this.prisma.weatherStation.findFirst({ where: { organizationId: building.organizationId, buildingId: null, isActive: true }, select: { id: true } }) : null);
    // One line per kind of data the building has: live energy, every resource type
    // (water, waste …) that has data, and weather. Each line = hours with live values.
    const hourCount = (filter: Prisma.Sql) =>
      count(Prisma.sql`SELECT COUNT(DISTINCT date_trunc('hour', t."recordedAt"))::int AS n
        FROM "LiveData" t JOIN "Parameter" p ON p."id" = t."parameterId"
        LEFT JOIN "AssetParameter" ap ON ap."parameterId" = t."parameterId"
             AND ap."deviceId" IS NOT DISTINCT FROM t."deviceId" AND ap."equipmentId" IS NOT DISTINCT FROM t."equipmentId"
        WHERE t."buildingId" = ${buildingId} AND t."recordedAt" >= ${from} AND t."recordedAt" < ${nowEnd} AND (${filter})`);
    const exists = (filter: Prisma.Sql) =>
      count(Prisma.sql`SELECT (EXISTS (SELECT 1 FROM "PredictedData" t JOIN "Parameter" p ON p."id" = t."parameterId" WHERE t."buildingId" = ${buildingId} AND (${filter}))
        OR EXISTS (SELECT 1 FROM "LiveData" t JOIN "Parameter" p ON p."id" = t."parameterId" WHERE t."buildingId" = ${buildingId} AND (${filter})))::int AS n`);
    const energyFilter = Prisma.sql`ap."isEnergyMeter" = true OR (${Prisma.raw(ENERGY_PARAMETER_FILTER)})`;
    const types = await this.prisma.$queryRaw<ResourceDef[]>`SELECT * FROM "ResourceType" WHERE "isActive" = true ORDER BY "sortOrder", "name"`.catch(() => [] as ResourceDef[]);
    const expected = hours(from, nowEnd);
    const rows: { key: string; label: string; have: number; expected: number }[] = [
      { key: 'energy', label: 'Energy', have: await hourCount(energyFilter), expected },
    ];
    for (const t of types) {
      const filter = resourceFilter(t);
      if (!(await exists(filter))) continue;
      rows.push({ key: t.key, label: t.name, have: await hourCount(filter), expected });
    }
    if (station) {
      const weather = await count(
        Prisma.sql`SELECT COUNT(DISTINCT date_trunc('hour', w."recordedAt"))::int AS n FROM "WeatherReading" w WHERE w."weatherStationId" = ${station.id} AND w."recordedAt" >= ${from} AND w."recordedAt" < ${nowEnd}`,
      );
      rows.push({ key: 'weather', label: 'Weather', have: weather, expected });
    }
    return rows;
  }

  /** 1 Jan – 31 Dec of a calendar year ("YYYY-MM-DD"); the building's current year by default. */
  private async calendarYear(buildingId: string, yearInput?: string) {
    const b = await this.prisma.building.findUnique({ where: { id: buildingId }, select: { timezone: true } });
    let current: number;
    try {
      current = Number(new Intl.DateTimeFormat('en-CA', { timeZone: b?.timezone || 'Asia/Dubai', year: 'numeric' }).format(new Date()));
    } catch {
      current = new Date().getUTCFullYear();
    }
    const asked = Number(yearInput);
    const year = Number.isInteger(asked) && asked >= 1990 && asked <= 2100 ? asked : current;
    return { year, from: `${year}-01-01`, to: `${year}-12-31` };
  }

}
