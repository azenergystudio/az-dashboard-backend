import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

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
import {
  deleteEntityData,
  ensureMiscRoom,
  getMappedRooms,
  setMappedRooms,
} from 'src/common/utils/asset-extras.util';
import { Prisma } from '../generated/prisma/client';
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

  /** Room from the DTO, or the building's MISC room. */
  private async roomFor(dto: { roomId?: string; buildingId?: string }, user: AuthenticatedUser) {
    if (dto.roomId) {
      await this.tenancy.assertRoom(user, dto.roomId);
      return dto.roomId;
    }
    if (!dto.buildingId)
      throw new BadRequestException('Choose a room, or a building to use its MISC room.');
    await this.tenancy.assertBuilding(user, dto.buildingId);
    return ensureMiscRoom(this.prisma, dto.buildingId);
  }

  private async assertMappedRooms(user: AuthenticatedUser, roomIds?: string[]) {
    for (const roomId of roomIds ?? []) await this.tenancy.assertRoom(user, roomId);
  }

  /** Adds `connectedRooms` (mapped rooms) to sensor rows. */
  private async withRooms<T extends { id: string }>(rows: T[]) {
    if (!rows.length) return rows as (T & { connectedRooms: any[] })[];
    const maps = await this.prisma.$queryRaw<{ sensorId: string; id: string; name: string; roomNumber: string; floorId: string }[]>`
        SELECT m."sensorId", r."id", r."name", r."roomNumber", r."floorId"
        FROM "SensorRoomMapping" m JOIN "Room" r ON r."id" = m."roomId"
        WHERE m."sensorId" IN (${Prisma.join(rows.map((r) => r.id))})`;
    return rows.map((row) => ({
      ...row,
      connectedRooms: maps.filter((m) => m.sensorId === row.id).map(({ sensorId: _s, ...room }) => room),
    }));
  }

  async create(dto: CreateSensorDto, user: AuthenticatedUser) {
    const roomId = await this.roomFor(dto, user);
    await this.assertMappedRooms(user, dto.connectedRoomIds);
    const seqNo = await getNextSeqNo(this.prisma, 'sensor');
    const sensor = await this.prisma.sensor.create({
      data: {
        seqNo,
        name: dto.name,
        tag: dto.tag,
        type: dto.type,
        unit: dto.unit,
        roomId,
      },
      include: sensorInclude,
    });
    if (dto.connectedRoomIds)
      await setMappedRooms(this.prisma, 'sensor', sensor.id, dto.connectedRoomIds.filter((id) => id !== roomId));
    return (await this.withRooms([sensor]))[0];
  }

  async findAll(query: SensorQueryDto, user: AuthenticatedUser) {
    const pagination = buildPrismaQuery(query, ['name', 'tag', 'type', 'unit']);
    const where: Record<string, any> = {
      ...pagination.where,
      ...this.tenancy.inRoomWhere(user, query.organizationId),
    };
    applyLocationFilters(where, query);
    if (query.type) where.type = { contains: query.type, mode: 'insensitive' };

    const page: any = await prismaPaginate(this.prisma, this.prisma.sensor, {
      ...pagination,
      where,
      include: sensorInclude,
    });
    const key = Array.isArray(page?.data) ? 'data' : Array.isArray(page?.items) ? 'items' : null;
    if (key) page[key] = await this.withRooms(page[key]);
    return page;
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const sensor = await this.prisma.sensor.findFirst({
      where: { id, ...this.tenancy.inRoomWhere(user) },
      include: sensorInclude,
    });
    if (!sensor)
      throw new NotFoundException(`Sensor with ID "${id}" not found`);
    return (await this.withRooms([sensor]))[0];
  }

  async update(id: string, dto: UpdateSensorDto, user: AuthenticatedUser) {
    const current = await this.findOne(id, user);
    const roomId = dto.roomId || dto.buildingId ? await this.roomFor(dto, user) : current.roomId;
    await this.assertMappedRooms(user, dto.connectedRoomIds);
    await this.prisma.sensor.update({
      where: { id },
      data: {
        name: dto.name,
        tag: dto.tag,
        type: dto.type,
        unit: dto.unit,
        roomId,
      },
    });
    if (dto.connectedRoomIds)
      await setMappedRooms(this.prisma, 'sensor', id, dto.connectedRoomIds.filter((r) => r !== roomId));
    return this.findOne(id, user);
  }

  async getRooms(id: string, user: AuthenticatedUser) {
    await this.findOne(id, user);
    return getMappedRooms(this.prisma, 'sensor', id);
  }

  async setRooms(id: string, roomIds: string[], user: AuthenticatedUser) {
    const sensor = await this.findOne(id, user);
    await this.assertMappedRooms(user, roomIds);
    await setMappedRooms(this.prisma, 'sensor', id, (roomIds ?? []).filter((r) => r !== sensor.roomId));
    return getMappedRooms(this.prisma, 'sensor', id);
  }

  async remove(id: string, user: AuthenticatedUser) {
    await this.findOne(id, user);
    await deleteEntityData(this.prisma, id);
    return this.prisma.sensor.delete({ where: { id } });
  }
}
