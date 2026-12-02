import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { buildPrismaQuery } from 'src/common/utils/prisma-query.util';
import { prismaPaginate } from 'src/common/utils/prisma-pagination';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { TenancyService } from 'src/tenancy/tenancy.service';
import { CreateRoomDto } from './dto/create-room.dto';
import { UpdateRoomDto } from './dto/update-room.dto';
import { RoomQueryDto } from './dto/room-query.dto';

const roomInclude = {
  floor: {
    select: {
      id: true,
      name: true,
      floorNumber: true,
      buildingId: true,
      building: { select: { id: true, name: true, organizationId: true } },
    },
  },
  _count: { select: { devices: true, equipment: true } },
} as const;

@Injectable()
export class RoomsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  async create(dto: CreateRoomDto, user: AuthenticatedUser) {
    await this.tenancy.assertFloor(user, dto.floorId);
    const roomNumber = dto.roomNumber.trim();

    const existing = await this.prisma.room.findFirst({
      where: { floorId: dto.floorId, roomNumber },
    });
    if (existing)
      throw new ConflictException('Room number already exists on this floor');

    const seqNo = await getNextSeqNo(this.prisma, 'room');
    return this.prisma.room.create({
      data: {
        ...dto,
        polygon: (dto.polygon ?? undefined) as any,
        seqNo,
        roomNumber,
        name: dto.name.trim(),
      },
      include: roomInclude,
    });
  }

  async findAll(query: RoomQueryDto, user: AuthenticatedUser) {
    const prismaQuery = buildPrismaQuery(query, ['name', 'roomNumber']);
    const where: Record<string, any> = {
      ...prismaQuery.where,
      ...this.tenancy.roomWhere(user, query.organizationId),
    };
    if (query.floorId) where.floorId = query.floorId;
    if (query.buildingId)
      where.floor = { ...(where.floor ?? {}), buildingId: query.buildingId };
    if (query.isActive !== undefined) where.isActive = query.isActive;

    return prismaPaginate(this.prisma, this.prisma.room, {
      ...prismaQuery,
      where,
      include: roomInclude,
    });
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const room = await this.prisma.room.findFirst({
      where: { id, ...this.tenancy.roomWhere(user) },
      include: roomInclude,
    });
    if (!room) throw new NotFoundException('Room not found');
    return room;
  }

  async update(id: string, dto: UpdateRoomDto, user: AuthenticatedUser) {
    const current = await this.findOne(id, user);
    const floorId = dto.floorId ?? current.floorId;
    if (dto.floorId && dto.floorId !== current.floorId) {
      await this.tenancy.assertFloor(user, dto.floorId);
    }

    // Use the stored floor when only the number changes (the old code compared
    // against `dto.floorId`, which is undefined on partial updates).
    if (dto.roomNumber || dto.floorId) {
      const existing = await this.prisma.room.findFirst({
        where: {
          floorId,
          roomNumber: dto.roomNumber?.trim() ?? current.roomNumber,
          NOT: { id },
        },
      });
      if (existing)
        throw new ConflictException('Room number already exists on this floor');
    }

    const { polygon, ...rest } = dto;
    return this.prisma.room.update({
      where: { id },
      data: {
        ...rest,
        ...(polygon !== undefined
          ? {
              polygon:
                polygon === null
                  ? Prisma.DbNull
                  : (polygon as Prisma.InputJsonValue),
            }
          : {}),
      },
      include: roomInclude,
    });
  }

  /**
   * Deactivate (default) or, with permanent = true, delete the record and
   * everything that depends on it. A permanent delete cannot be undone.
   */
  async remove(id: string, user: AuthenticatedUser, permanent = false) {
    await this.findOne(id, user);
    if (permanent)
      await this.tenancy.assertMayDeletePermanently(user, { roomId: id });
    if (permanent)
      return this.prisma.room
        .delete({ where: { id } })
        .then(() => ({ id, deleted: true }));
    return this.prisma.room.update({
      where: { id },
      data: { isActive: false },
    });
  }
}
