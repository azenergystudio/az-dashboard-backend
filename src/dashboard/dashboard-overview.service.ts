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

  /** span: 'all' = everything up to now (default); 'year' = the last 12 months up to today. */
  async overview(user: AuthenticatedUser, buildingId: string, span?: string) {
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
        ? this.lastYear(buildingId).then(({ from, to }) => this.energy.summary(user, buildingId, 'cumulative', from, to))
        : this.energy.summary(user, buildingId, 'cumulative'),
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
      },
      weather: energy.weather,
      alerts: { summary: alerts.summary, latest: alerts.items.slice(0, 5) },
    };
  }

  /** Today and the same date a year earlier ("YYYY-MM-DD", building time zone). */
  private async lastYear(buildingId: string) {
    const b = await this.prisma.building.findUnique({ where: { id: buildingId }, select: { timezone: true } });
    let today: string;
    try {
      today = new Intl.DateTimeFormat('en-CA', { timeZone: b?.timezone || 'Asia/Dubai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    } catch {
      today = new Date().toISOString().slice(0, 10);
    }
    const from = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
    return { from: from.endsWith('02-29') ? `${from.slice(0, 8)}28` : from, to: today };
  }
}
