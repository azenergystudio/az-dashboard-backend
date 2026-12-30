import { BadRequestException, Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { TenancyService } from '../tenancy/tenancy.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { EnergyService } from '../analytics/energy.service';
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
  async overview(user: AuthenticatedUser, buildingId: string, span?: string, yearInput?: string) {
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

    const [energy, alerts] = await Promise.all([
      span === 'year'
        ? this.calendarYear(buildingId, yearInput).then(({ from, to }) => this.energy.summary(user, buildingId, 'cumulative', from, to, 'month'))
        : this.energy.summary(user, buildingId, 'cumulative', undefined, undefined, 'month'),
      this.alerts.list(user, buildingId, { limit: 5 }),
    ]);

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
        window: energy.window,
        latest: (energy as any).latest ?? null,
        span: span === 'year' ? 'year' : 'all',
        year: span === 'year' ? (await this.calendarYear(buildingId, yearInput)).year : null,
      },
      weather: energy.weather,
      alerts: { summary: alerts.summary, latest: alerts.items.slice(0, 5) },
    };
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
