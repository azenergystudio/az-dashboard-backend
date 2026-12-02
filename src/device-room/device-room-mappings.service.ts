import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { buildPrismaQuery } from 'src/common/utils/prisma-query.util';
import { paginate } from 'src/common/utils/pagination.util';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { TenancyService } from 'src/tenancy/tenancy.service';
import { CreateDeviceRoomMappingDto } from './dto/create-device-room-mapping.dto';
import { DeviceRoomMappingQueryDto } from './dto/device-room-mapping-query.dto';

const mappingInclude = {
  device: { select: { id: true, tag: true, name: true, roomId: true } },
  room: { select: { id: true, name: true, roomNumber: true, floorId: true } },
} as const;

/**
 * A device physically sits in one room (Device.roomId) and can additionally
 * serve other rooms through these mappings. Readings are cumulative, so they
 * are never split between the mapped rooms.
 */
@Injectable()
export class DeviceRoomMappingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  async create(dto: CreateDeviceRoomMappingDto, user: AuthenticatedUser) {
    const device = await this.tenancy.assertDevice(user, dto.deviceId);
    await this.tenancy.assertRoom(user, dto.roomId);
    if (device.roomId === dto.roomId) {
      throw new BadRequestException(
        'The device is already physically installed in this room.',
      );
    }

    const exists = await this.prisma.deviceRoomMapping.findFirst({
      where: { deviceId: dto.deviceId, roomId: dto.roomId },
    });
    if (exists) throw new ConflictException('Mapping already exists');

    const seqNo = await getNextSeqNo(this.prisma, 'deviceRoomMapping');
    return this.prisma.deviceRoomMapping.create({
      data: { seqNo, ...dto },
      include: mappingInclude,
    });
  }

  private scope(user: AuthenticatedUser, organizationId?: string) {
    const deviceScope = this.tenancy.inRoomWhere(user, organizationId);
    return Object.keys(deviceScope).length ? { device: deviceScope } : {};
  }

  async findAll(query: DeviceRoomMappingQueryDto, user: AuthenticatedUser) {
    const prismaQuery = buildPrismaQuery(query);
    const where: Record<string, any> = {
      ...prismaQuery.where,
      ...this.scope(user, query.organizationId),
    };
    if (query.deviceId) where.deviceId = query.deviceId;
    if (query.roomId) where.roomId = query.roomId;
    if (query.floorId) where.room = { floorId: query.floorId };
    if (query.buildingId)
      where.room = {
        ...(where.room ?? {}),
        floor: { buildingId: query.buildingId },
      };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.deviceRoomMapping.findMany({
        ...prismaQuery,
        where,
        include: mappingInclude,
      }),
      this.prisma.deviceRoomMapping.count({ where }),
    ]);
    return paginate(items, total, query.page, query.limit);
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const mapping = await this.prisma.deviceRoomMapping.findFirst({
      where: { id, ...this.scope(user) },
      include: mappingInclude,
    });
    if (!mapping) throw new NotFoundException('Mapping not found');
    return mapping;
  }

  async remove(id: string, user: AuthenticatedUser) {
    await this.findOne(id, user);
    await this.prisma.deviceRoomMapping.delete({ where: { id } });
    return { message: 'Mapping deleted successfully' };
  }
}
