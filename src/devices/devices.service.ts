import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { buildPrismaQuery } from 'src/common/utils/prisma-query.util';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { prismaPaginate } from 'src/common/utils/prisma-pagination';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { TenancyService } from 'src/tenancy/tenancy.service';
import { CreateDeviceDto } from './dto/create-device.dto';
import { UpdateDeviceDto } from './dto/update-device.dto';
import { DeviceQueryDto } from './dto/device-query.dto';

export const roomLocationSelect = {
  id: true,
  name: true,
  roomNumber: true,
  floorId: true,
  floor: {
    select: {
      id: true,
      name: true,
      floorNumber: true,
      buildingId: true,
      building: { select: { id: true, name: true, organizationId: true, timezone: true } },
    },
  },
} as const;

const deviceInclude = {
  deviceType: { select: { id: true, name: true } },
  room: { select: roomLocationSelect },
  connectedRooms: {
    select: { room: { select: { id: true, name: true, roomNumber: true } } },
  },
  parentDevice: { select: { id: true, tag: true, name: true } },
  childDevices: { select: { id: true, tag: true, name: true } },
  equipment: {
    select: { equipment: { select: { id: true, tag: true, name: true } } },
  },
} as const;

/**
 * Applies building / floor / room filters on top of the tenant scope.
 * With `includeMapped`, items mapped to the room/floor through
 * `connectedRooms` match too (physical location OR room mapping).
 */
export function applyLocationFilters(
  where: Record<string, any>,
  query: {
    buildingId?: string;
    floorId?: string;
    roomId?: string;
    includeMapped?: boolean;
  },
  mappedRelation?: 'connectedRooms',
) {
  const physical: Record<string, any> = {};
  if (query.roomId) physical.roomId = query.roomId;
  if (query.floorId || query.buildingId) {
    const room = { ...(where.room ?? {}) };
    const floor = { ...(room.floor ?? {}) };
    if (query.floorId) room.floorId = query.floorId;
    if (query.buildingId) floor.buildingId = query.buildingId;
    if (Object.keys(floor).length) room.floor = floor;
    physical.room = room;
  }

  if (
    query.includeMapped &&
    mappedRelation &&
    (query.roomId || query.floorId)
  ) {
    const mappedRoom: Record<string, any> = query.roomId
      ? { id: query.roomId }
      : { floorId: query.floorId };
    where.AND = [
      ...(where.AND ?? []),
      { OR: [physical, { [mappedRelation]: { some: { room: mappedRoom } } }] },
    ];
    return where;
  }

  Object.assign(where, physical);
  return where;
}

@Injectable()
export class DevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  private async assertDeviceType(id: string) {
    const type = await this.prisma.deviceType.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!type) throw new NotFoundException('Device type not found');
  }

  private async assertSerialFree(serialNumber: string, exceptId?: string) {
    const exists = await this.prisma.device.findFirst({
      where: { serialNumber, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true },
    });
    if (exists) throw new ConflictException('Serial number already exists');
  }

  /** Parent meter: same building, not itself, no loop. */
  private async assertParent(
    parentId: string | null | undefined,
    roomId: string,
    selfId?: string,
  ) {
    if (!parentId) return;
    if (parentId === selfId)
      throw new ConflictException('A meter cannot be its own parent.');
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { floor: { select: { buildingId: true } } },
    });
    const parent = await this.prisma.device.findFirst({
      where: {
        id: parentId,
        room: { floor: { buildingId: room?.floor.buildingId } },
      },
      select: { id: true },
    });
    if (!parent)
      throw new NotFoundException('Parent meter not found in this building.');
    for (
      let id: string | null = parentId, depth = 0;
      id && depth < 50;
      depth++
    ) {
      if (id === selfId)
        throw new ConflictException(
          'This would make a loop in the meter hierarchy.',
        );
      id =
        (
          await this.prisma.device.findUnique({
            where: { id },
            select: { parentDeviceId: true },
          })
        )?.parentDeviceId ?? null;
    }
  }

  async create(dto: CreateDeviceDto, user: AuthenticatedUser) {
    await this.tenancy.assertRoom(user, dto.roomId);
    await this.assertParent(dto.parentDeviceId, dto.roomId);
    await this.assertDeviceType(dto.deviceTypeId);
    if (dto.serialNumber) await this.assertSerialFree(dto.serialNumber);

    const seqNo = await getNextSeqNo(this.prisma, 'device');
    return this.prisma.device.create({
      data: { seqNo, ...dto },
      include: deviceInclude,
    });
  }

  async findAll(query: DeviceQueryDto, user: AuthenticatedUser) {
    const prismaQuery = buildPrismaQuery(query, [
      'tag',
      'name',
      'manufacturer',
      'model',
      'serialNumber',
    ]);
    const where: Record<string, any> = {
      ...prismaQuery.where,
      ...this.tenancy.inRoomWhere(user, query.organizationId),
    };
    applyLocationFilters(where, query, 'connectedRooms');
    if (query.deviceTypeId) where.deviceTypeId = query.deviceTypeId;
    if (query.isActive !== undefined) where.isActive = query.isActive;

    return prismaPaginate(this.prisma, this.prisma.device, {
      ...prismaQuery,
      where,
      include: deviceInclude,
    });
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const device = await this.prisma.device.findFirst({
      where: { id, ...this.tenancy.inRoomWhere(user) },
      include: deviceInclude,
    });
    if (!device) throw new NotFoundException('Device not found');
    return device;
  }

  async update(id: string, dto: UpdateDeviceDto, user: AuthenticatedUser) {
    const current = await this.findOne(id, user);
    if (dto.parentDeviceId !== undefined)
      await this.assertParent(
        dto.parentDeviceId,
        dto.roomId ?? current.roomId,
        id,
      );
    if (dto.roomId) await this.tenancy.assertRoom(user, dto.roomId);
    if (dto.deviceTypeId) await this.assertDeviceType(dto.deviceTypeId);
    if (dto.serialNumber) await this.assertSerialFree(dto.serialNumber, id);

    return this.prisma.device.update({
      where: { id },
      data: dto,
      include: deviceInclude,
    });
  }

  /** Soft delete: telemetry history is kept (a hard delete cascaded and erased it). */
  /**
   * Deactivate (default) or, with permanent = true, delete the record and
   * everything that depends on it. A permanent delete cannot be undone.
   */
  async remove(id: string, user: AuthenticatedUser, permanent = false) {
    await this.findOne(id, user);
    if (permanent)
      await this.tenancy.assertMayDeletePermanently(user, { entityId: id });
    if (permanent)
      return this.prisma.device
        .delete({ where: { id } })
        .then(() => ({ id, deleted: true }));
    return this.prisma.device.update({
      where: { id },
      data: { isActive: false },
    });
  }
}
