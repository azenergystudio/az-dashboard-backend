import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { buildPrismaQuery } from 'src/common/utils/prisma-query.util';
import { prismaPaginate } from 'src/common/utils/prisma-pagination';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { TenancyService } from 'src/tenancy/tenancy.service';
import { CreateFloorDto } from './dto/create-floor.dto';
import { UpdateFloorDto } from './dto/update-floor.dto';
import { FloorQueryDto } from './dto/floor-query.dto';
import { UploadFloorPlanDto } from './dto/upload-floor-plan.dto';
import { SaveRoomLayoutDto } from './dto/save-room-layout.dto';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AuthorizationService } from 'src/authorization/authorization.service';
import { isSuperAdmin } from 'src/tenancy/tenancy.service';
import { PermissionsList } from 'src/auth/constants/permissions';
import { Prisma } from '../generated/prisma/client';
import { FloorPlanStorage } from './floor-plan.storage';

const floorInclude = {
  building: { select: { id: true, name: true, organizationId: true } },
  _count: { select: { rooms: true } },
} as const;

@Injectable()
export class FloorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
    private readonly storage: FloorPlanStorage,
    private readonly authorization: AuthorizationService,
  ) {}

  /** Adds `hasPlanImage` and hides the on-disk file name. */
  private present<T extends { planImagePath?: string | null }>(floor: T) {
    const { planImagePath, ...rest } = floor;
    return { ...rest, hasPlanImage: Boolean(planImagePath) };
  }

  async create(dto: CreateFloorDto, user: AuthenticatedUser) {
    await this.tenancy.assertBuilding(user, dto.buildingId);

    const existing = await this.prisma.floor.findFirst({
      where: { buildingId: dto.buildingId, floorNumber: dto.floorNumber },
    });
    if (existing)
      throw new ConflictException(
        'Floor number already exists in this building',
      );

    const seqNo = await getNextSeqNo(this.prisma, 'floor');
    const floor = await this.prisma.floor.create({
      data: { seqNo, ...dto, name: dto.name.trim() },
      include: floorInclude,
    });
    return this.present(floor);
  }

  async findAll(query: FloorQueryDto, user: AuthenticatedUser) {
    const prismaQuery = buildPrismaQuery(query, ['name']);
    const where: Record<string, any> = {
      ...prismaQuery.where,
      ...this.tenancy.floorWhere(user, query.organizationId),
    };
    if (query.buildingId) where.buildingId = query.buildingId;
    if (query.isActive !== undefined) where.isActive = query.isActive;

    const result = await prismaPaginate(this.prisma, this.prisma.floor, {
      ...prismaQuery,
      where,
      include: floorInclude,
    });
    const items = (result.items as any[]).map((floor) => this.present(floor));
    return { ...result, items, data: items };
  }

  private async findOwned(id: string, user: AuthenticatedUser) {
    const floor = await this.prisma.floor.findFirst({
      where: { id, ...this.tenancy.floorWhere(user) },
      include: floorInclude,
    });
    if (!floor) throw new NotFoundException('Floor not found');
    return floor;
  }

  async findOne(id: string, user: AuthenticatedUser) {
    return this.present(await this.findOwned(id, user));
  }

  async update(id: string, dto: UpdateFloorDto, user: AuthenticatedUser) {
    const current = await this.findOwned(id, user);
    const buildingId = dto.buildingId ?? current.buildingId;
    if (dto.buildingId && dto.buildingId !== current.buildingId) {
      await this.tenancy.assertBuilding(user, dto.buildingId);
    }

    const floorNumber = dto.floorNumber ?? current.floorNumber;
    if (dto.floorNumber !== undefined || dto.buildingId) {
      const existing = await this.prisma.floor.findFirst({
        where: { buildingId, floorNumber, NOT: { id } },
      });
      if (existing)
        throw new ConflictException(
          'Floor number already exists in this building',
        );
    }

    const floor = await this.prisma.floor.update({
      where: { id },
      data: dto,
      include: floorInclude,
    });
    return this.present(floor);
  }

  /**
   * Deactivate (default) or, with permanent = true, delete the record and
   * everything that depends on it. A permanent delete cannot be undone.
   */
  async remove(id: string, user: AuthenticatedUser, permanent = false) {
    await this.findOwned(id, user);
    if (permanent)
      await this.tenancy.assertMayDeletePermanently(user, { floorId: id });
    if (permanent)
      return this.prisma.floor
        .delete({ where: { id } })
        .then(() => ({ id, deleted: true }));
    return this.prisma.floor.update({
      where: { id },
      data: { isActive: false },
    });
  }

  // ------------------------------------------------------------------ plan

  async uploadPlan(
    id: string,
    dto: UploadFloorPlanDto,
    user: AuthenticatedUser,
  ) {
    const floor = await this.findOwned(id, user);
    const { fileName, mime } = await this.storage.save(id, dto.dataUrl);

    const updated = await this.prisma.floor.update({
      where: { id },
      data: {
        planImagePath: fileName,
        planImageMime: mime,
        planImageWidth: dto.width ?? null,
        planImageHeight: dto.height ?? null,
      },
      include: floorInclude,
    });

    // Keep only the newest image.
    await this.storage.remove(floor.planImagePath);
    return this.present(updated);
  }

  async removePlan(id: string, user: AuthenticatedUser) {
    const floor = await this.findOwned(id, user);
    await this.storage.remove(floor.planImagePath);
    const updated = await this.prisma.floor.update({
      where: { id },
      data: {
        planImagePath: null,
        planImageMime: null,
        planImageWidth: null,
        planImageHeight: null,
      },
      include: floorInclude,
    });
    return this.present(updated);
  }

  async planImage(id: string, user: AuthenticatedUser) {
    const floor = await this.findOwned(id, user);
    if (!floor.planImagePath)
      throw new NotFoundException('This floor has no floor-plan image.');
    return {
      stream: this.storage.open(floor.planImagePath),
      mime: floor.planImageMime ?? 'application/octet-stream',
    };
  }

  // ----------------------------------------------------------- room layout

  async saveRoomLayout(
    id: string,
    dto: SaveRoomLayoutDto,
    user: AuthenticatedUser,
  ) {
    const floor = await this.findOwned(id, user);
    const creating = dto.rooms.filter((room) => !room.id);
    if (creating.length && !isSuperAdmin(user)) {
      const permissions = await this.authorization.getPermissions(
        user.id,
        user.roleId,
      );
      if (!permissions.has(PermissionsList.ROOMS_CREATE))
        throw new ForbiddenException(
          'You do not have permission to create rooms.',
        );
    }

    for (const room of dto.rooms) {
      if (room.polygon.length < 3)
        throw new BadRequestException(
          `"${room.name}" needs at least 3 boundary points.`,
        );
      if (!room.name.trim())
        throw new BadRequestException('Every room needs a name.');
    }

    const centroid = (points: { x: number; y: number }[]) => {
      let area = 0,
        cx = 0,
        cy = 0;
      points.forEach((a, i) => {
        const b = points[(i + 1) % points.length];
        const cross = a.x * b.y - b.x * a.y;
        area += cross;
        cx += (a.x + b.x) * cross;
        cy += (a.y + b.y) * cross;
      });
      if (Math.abs(area) < 1e-6) {
        return {
          x: points.reduce((s, p) => s + p.x, 0) / points.length,
          y: points.reduce((s, p) => s + p.y, 0) / points.length,
        };
      }
      return { x: cx / (3 * area), y: cy / (3 * area) };
    };

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.room.findMany({
        where: { floorId: id },
        select: { id: true, roomNumber: true },
      });
      const ids = new Set(existing.map((room) => room.id));
      const numbers = new Set(
        existing.map((room) => room.roomNumber.toLowerCase()),
      );
      const prefix =
        floor.name
          .replace(/[^A-Za-z0-9]+/g, '')
          .slice(0, 4)
          .toUpperCase() || `F${floor.floorNumber}`;
      let seqNo =
        (
          await tx.room.findFirst({
            orderBy: { seqNo: 'desc' },
            select: { seqNo: true },
          })
        )?.seqNo ?? 0;
      let created = 0;
      let updated = 0;

      for (const room of dto.rooms) {
        const polygon = room.polygon.map((p) => ({
          x: Math.round(p.x * 10) / 10,
          y: Math.round(p.y * 10) / 10,
        }));
        const center = centroid(polygon);
        if (room.id) {
          if (!ids.has(room.id))
            throw new BadRequestException(
              `Room ${room.id} is not on this floor.`,
            );
          await tx.room.update({
            where: { id: room.id },
            data: {
              name: room.name.trim(),
              polygon: polygon as Prisma.InputJsonValue,
              centerX: center.x,
              centerY: center.y,
              isActive: true,
            },
          });
          updated++;
        } else {
          let roomNumber = room.roomNumber?.trim();
          if (roomNumber && numbers.has(roomNumber.toLowerCase()))
            throw new BadRequestException(
              `Room number ${roomNumber} already exists on this floor.`,
            );
          for (
            let n = existing.length + created + 1;
            !roomNumber || numbers.has(roomNumber.toLowerCase());
            n++
          )
            roomNumber = `${prefix}-R${String(n).padStart(2, '0')}`;
          numbers.add(roomNumber.toLowerCase());
          await tx.room.create({
            data: {
              seqNo: ++seqNo,
              floorId: id,
              name: room.name.trim(),
              roomNumber,
              polygon: polygon as Prisma.InputJsonValue,
              centerX: center.x,
              centerY: center.y,
            },
          });
          created++;
        }
      }

      let cleared = 0;
      for (const roomId of dto.clearRoomIds ?? []) {
        if (!ids.has(roomId)) continue;
        await tx.room.update({
          where: { id: roomId },
          data: { polygon: Prisma.DbNull, centerX: null, centerY: null },
        });
        cleared++;
      }
      return { created, updated, cleared };
    });
  }

  // ---------------------------------------------------------------- layout

  async layout(id: string, user: AuthenticatedUser) {
    const floor = await this.findOwned(id, user);

    const rooms = await this.prisma.room.findMany({
      where: { floorId: id, isActive: true },
      orderBy: [{ roomNumber: 'asc' }],
      select: {
        id: true,
        name: true,
        roomNumber: true,
        polygon: true,
        centerX: true,
        centerY: true,
        devices: {
          where: { isActive: true },
          select: {
            id: true,
            tag: true,
            name: true,
            manufacturer: true,
            model: true,
            serialNumber: true,
            protocol: true,
            roomId: true,
            deviceType: { select: { id: true, name: true } },
            connectedRooms: {
              select: {
                room: {
                  select: {
                    id: true,
                    name: true,
                    roomNumber: true,
                    floorId: true,
                  },
                },
              },
            },
          },
        },
        equipment: {
          where: { isActive: true },
          select: {
            id: true,
            tag: true,
            name: true,
            manufacturer: true,
            model: true,
            roomId: true,
            equipmentType: { select: { id: true, name: true } },
            connectedRooms: {
              select: {
                room: {
                  select: {
                    id: true,
                    name: true,
                    roomNumber: true,
                    floorId: true,
                  },
                },
              },
            },
            devices: {
              select: {
                device: { select: { id: true, tag: true, name: true } },
              },
            },
          },
        },
        sensors: {
          select: { id: true, tag: true, name: true, type: true, unit: true },
        },
        lightingInstallations: {
          select: {
            id: true,
            quantity: true,
            lighting: {
              select: { id: true, tag: true, name: true, wattage: true },
            },
          },
        },
        // Devices installed in OTHER rooms that also serve this room.
        deviceRoomMappings: {
          select: {
            device: {
              select: {
                id: true,
                tag: true,
                name: true,
                roomId: true,
                room: { select: { id: true, name: true, roomNumber: true } },
              },
            },
          },
        },
        equipmentRoomMappings: {
          select: {
            equipment: {
              select: {
                id: true,
                tag: true,
                name: true,
                roomId: true,
                room: { select: { id: true, name: true, roomNumber: true } },
              },
            },
          },
        },
      },
    });

    const flatten = <T extends { room: unknown }>(list: T[]) =>
      list.map((item) => item.room);

    // Sensors / lighting: own tag, name and mapped rooms (raw: added in 20261228200000).
    const sensorIds = rooms.flatMap((r) => r.sensors.map((x) => x.id));
    const lightIds = rooms.flatMap((r) => r.lightingInstallations.map((x) => x.id));
    const [lightTags, sensorMaps, lightMaps]: any[][] = await Promise.all([
      lightIds.length
        ? this.prisma.$queryRaw<any[]>`SELECT "id", "tag", "name" FROM "LightingInstallation" WHERE "id" IN (${Prisma.join(lightIds)})`
        : Promise.resolve([] as any[]),
      sensorIds.length
        ? this.prisma.$queryRaw<any[]>`
            SELECT m."sensorId" AS "itemId", r."id", r."name", r."roomNumber", r."floorId"
            FROM "SensorRoomMapping" m JOIN "Room" r ON r."id" = m."roomId" WHERE m."sensorId" IN (${Prisma.join(sensorIds)})`
        : Promise.resolve([] as any[]),
      lightIds.length
        ? this.prisma.$queryRaw<any[]>`
            SELECT m."lightingInstallationId" AS "itemId", r."id", r."name", r."roomNumber", r."floorId"
            FROM "LightingRoomMapping" m JOIN "Room" r ON r."id" = m."roomId" WHERE m."lightingInstallationId" IN (${Prisma.join(lightIds)})`
        : Promise.resolve([] as any[]),
    ]);
    const tagOf = new Map(lightTags.map((t: any) => [t.id, t]));
    // HVAC / Other equipment (raw: column added in 20261230100000).
    const equipmentIds = rooms.flatMap((r) => r.equipment.map((e) => e.id));
    const categories = equipmentIds.length
      ? await this.prisma.$queryRaw<{ id: string; category: string }[]>`SELECT "id", "category" FROM "Equipment" WHERE "id" IN (${Prisma.join(equipmentIds)})`
      : [];
    const categoryOf = new Map(categories.map((c) => [c.id, c.category]));
    const roomsOf = (maps: any[], id: string) =>
      maps.filter((m) => m.itemId === id).map(({ itemId: _i, ...r }) => r);

    return {
      floor: this.present(floor),
      rooms: rooms.map((room) => ({
        id: room.id,
        name: room.name,
        roomNumber: room.roomNumber,
        polygon: room.polygon,
        centerX: room.centerX,
        centerY: room.centerY,
        devices: room.devices.map((device) => ({
          ...device,
          connectedRooms: flatten(device.connectedRooms).filter(
            (r: any) => r.id !== room.id,
          ),
        })),
        equipment: room.equipment.map((equipment) => ({
          ...equipment,
          category: categoryOf.get(equipment.id) ?? 'HVAC',
          devices: equipment.devices.map((item) => item.device),
          connectedRooms: flatten(equipment.connectedRooms).filter(
            (r: any) => r.id !== room.id,
          ),
        })),
        sensors: room.sensors.map((sensor) => ({
          ...sensor,
          connectedRooms: roomsOf(sensorMaps, sensor.id),
        })),
        lighting: room.lightingInstallations.map((li) => ({
          ...li,
          tag: (tagOf.get(li.id) as any)?.tag ?? `${li.lighting.tag}-${room.roomNumber}`,
          name: (tagOf.get(li.id) as any)?.name ?? null,
          connectedRooms: roomsOf(lightMaps, li.id),
        })),
        servedByDevices: room.deviceRoomMappings
          .map((mapping) => mapping.device)
          .filter((device) => device.roomId !== room.id),
        servedByEquipment: room.equipmentRoomMappings
          .map((mapping) => mapping.equipment)
          .filter((equipment) => equipment.roomId !== room.id),
      })),
    };
  }
}
