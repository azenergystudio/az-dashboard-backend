import { Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { buildPrismaQuery } from '../common/utils/prisma-query.util';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { prismaPaginate } from '../common/utils/prisma-pagination';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { TenancyService } from 'src/tenancy/tenancy.service';
import {
  applyLocationFilters,
  roomLocationSelect,
} from 'src/devices/devices.service';
import { CreateSensorDto } from './dto/create-sensor.dto';
import { UpdateSensorDto } from './dto/update-sensor.dto';
import { SensorQueryDto } from './dto/sensor-query.dto';

const sensorInclude = { room: { select: roomLocationSelect } } as const;

@Injectable()
export class SensorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  async create(dto: CreateSensorDto, user: AuthenticatedUser) {
    await this.tenancy.assertRoom(user, dto.roomId);
    const seqNo = await getNextSeqNo(this.prisma, 'sensor');
    return this.prisma.sensor.create({
      data: {
        seqNo,
        name: dto.name,
        tag: dto.tag,
        type: dto.type,
        unit: dto.unit,
        roomId: dto.roomId,
      },
      include: sensorInclude,
    });
  }

  async findAll(query: SensorQueryDto, user: AuthenticatedUser) {
    const pagination = buildPrismaQuery(query, ['name', 'tag', 'type', 'unit']);
    const where: Record<string, any> = {
      ...pagination.where,
      ...this.tenancy.inRoomWhere(user, query.organizationId),
    };
    applyLocationFilters(where, query);
    if (query.type) where.type = { contains: query.type, mode: 'insensitive' };

    return prismaPaginate(this.prisma, this.prisma.sensor, {
      ...pagination,
      where,
      include: sensorInclude,
    });
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const sensor = await this.prisma.sensor.findFirst({
      where: { id, ...this.tenancy.inRoomWhere(user) },
      include: sensorInclude,
    });
    if (!sensor)
      throw new NotFoundException(`Sensor with ID "${id}" not found`);
    return sensor;
  }

  async update(id: string, dto: UpdateSensorDto, user: AuthenticatedUser) {
    await this.findOne(id, user);
    if (dto.roomId) await this.tenancy.assertRoom(user, dto.roomId);
    return this.prisma.sensor.update({
      where: { id },
      data: {
        name: dto.name,
        tag: dto.tag,
        type: dto.type,
        unit: dto.unit,
        roomId: dto.roomId,
      },
      include: sensorInclude,
    });
  }

  async remove(id: string, user: AuthenticatedUser) {
    await this.findOne(id, user);
    return this.prisma.sensor.delete({ where: { id } });
  }
}
