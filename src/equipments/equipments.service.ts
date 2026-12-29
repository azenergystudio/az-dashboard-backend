import { Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from 'src/prisma/prisma.service';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { buildPrismaQuery } from 'src/common/utils/prisma-query.util';
import { prismaPaginate } from 'src/common/utils/prisma-pagination';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { TenancyService } from 'src/tenancy/tenancy.service';
import {
  applyLocationFilters,
  roomLocationSelect,
} from 'src/devices/devices.service';
import { CreateEquipmentDto } from './dto/create-equipments.dto';
import { UpdateEquipmentDto } from './dto/update-equipments.dto';
import { EquipmentQueryDto } from './dto/equipments-query.dto';

const equipmentInclude = {
  equipmentType: { select: { id: true, name: true } },
  room: { select: roomLocationSelect },
  connectedRooms: {
    select: { room: { select: { id: true, name: true, roomNumber: true } } },
  },
  // Meters attached to the equipment (exported as equipment_meters).
  devices: { select: { device: { select: { id: true, tag: true } } } },
} as const;

@Injectable()
export class EquipmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  private async assertType(id: string) {
    const type = await this.prisma.equipmentType.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!type) throw new NotFoundException('Equipment type not found');
  }

  async create(dto: CreateEquipmentDto, user: AuthenticatedUser) {
    await this.assertType(dto.equipmentTypeId);
    await this.tenancy.assertRoom(user, dto.roomId);

    const seqNo = await getNextSeqNo(this.prisma, 'equipment');
    return this.prisma.equipment.create({
      data: {
        seqNo,
        tag: dto.tag,
        name: dto.name,
        manufacturer: dto.manufacturer,
        model: dto.model,
        serialNumber: dto.serialNumber,
        equipmentTypeId: dto.equipmentTypeId,
        roomId: dto.roomId,
      },
      include: equipmentInclude,
    });
  }

  async findAll(query: EquipmentQueryDto, user: AuthenticatedUser) {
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
    if (query.equipmentTypeId) where.equipmentTypeId = query.equipmentTypeId;
    if (query.isActive !== undefined) where.isActive = query.isActive;

    return prismaPaginate(this.prisma, this.prisma.equipment, {
      ...prismaQuery,
      where,
      include: equipmentInclude,
    });
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const equipment = await this.prisma.equipment.findFirst({
      where: { id, ...this.tenancy.inRoomWhere(user) },
      include: {
        ...equipmentInclude,
        devices: {
          include: {
            device: {
              select: { id: true, tag: true, name: true, serialNumber: true },
            },
          },
        },
        connectedRooms: {
          include: {
            room: { select: { id: true, name: true, roomNumber: true } },
          },
        },
      },
    });
    if (!equipment) throw new NotFoundException('Equipment not found');
    return equipment;
  }

  async update(id: string, dto: UpdateEquipmentDto, user: AuthenticatedUser) {
    await this.findOne(id, user);
    if (dto.equipmentTypeId) await this.assertType(dto.equipmentTypeId);
    if (dto.roomId) await this.tenancy.assertRoom(user, dto.roomId);

    return this.prisma.equipment.update({
      where: { id },
      data: {
        ...(dto.tag !== undefined && { tag: dto.tag }),
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.manufacturer !== undefined && {
          manufacturer: dto.manufacturer,
        }),
        ...(dto.model !== undefined && { model: dto.model }),
        ...(dto.serialNumber !== undefined && {
          serialNumber: dto.serialNumber,
        }),
        ...(dto.equipmentTypeId !== undefined && {
          equipmentTypeId: dto.equipmentTypeId,
        }),
        ...(dto.roomId !== undefined && { roomId: dto.roomId }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
      include: equipmentInclude,
    });
  }

  /**
   * Deactivate (default) or, with permanent = true, delete the record and
   * everything that depends on it. A permanent delete cannot be undone.
   */
  async remove(id: string, user: AuthenticatedUser, permanent = false) {
    await this.findOne(id, user);
    if (permanent)
      await this.tenancy.assertMayDeletePermanently(user, { entityId: id });
    if (permanent)
      return this.prisma.equipment
        .delete({ where: { id } })
        .then(() => ({ id, deleted: true }));
    return this.prisma.equipment.update({
      where: { id },
      data: { isActive: false },
    });
  }
}
