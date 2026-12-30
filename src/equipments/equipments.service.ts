import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';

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

  /** HVAC / OTHER of each equipment (raw: column added in 20261230100000). */
  private async withCategory<T extends { id: string }>(items: T[]): Promise<(T & { category: string })[]> {
    if (!items.length) return [];
    const rows = await this.prisma.$queryRaw<{ id: string; category: string }[]>`SELECT "id", "category" FROM "Equipment" WHERE "id" IN (${Prisma.join(items.map((i) => i.id))})`;
    const of = new Map(rows.map((r) => [r.id, r.category]));
    return items.map((i) => ({ ...i, category: of.get(i.id) ?? 'HVAC' }));
  }

  private async setCategory(id: string, category?: string) {
    if (category === 'HVAC' || category === 'OTHER') await this.prisma.$executeRaw`UPDATE "Equipment" SET "category" = ${category} WHERE "id" = ${id}`;
  }

  async create(dto: CreateEquipmentDto, user: AuthenticatedUser) {
    const created = await this.createRow(dto, user);
    await this.setCategory(created.id, dto.category);
    return (await this.withCategory([created]))[0];
  }

  private async createRow(dto: CreateEquipmentDto, user: AuthenticatedUser) {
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
    if (query.category) {
      const ids = await this.prisma.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Equipment" WHERE "category" = ${query.category}`;
      where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), { id: { in: ids.map((r) => r.id) } }];
    }

    const page: any = await prismaPaginate(this.prisma, this.prisma.equipment, {
      ...prismaQuery,
      where,
      include: equipmentInclude,
    });
    for (const key of ['items', 'data']) if (Array.isArray(page?.[key])) page[key] = await this.withCategory(page[key]);
    return page;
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
    return (await this.withCategory([equipment]))[0];
  }

  async update(id: string, dto: UpdateEquipmentDto, user: AuthenticatedUser) {
    await this.findOne(id, user);
    if (dto.equipmentTypeId) await this.assertType(dto.equipmentTypeId);
    if (dto.roomId) await this.tenancy.assertRoom(user, dto.roomId);

    await this.setCategory(id, dto.category);
    const updated = await this.prisma.equipment.update({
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
    return (await this.withCategory([updated]))[0];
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
