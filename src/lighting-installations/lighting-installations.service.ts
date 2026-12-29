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
  lightingTags,
  setLightingTag,
  setMappedRooms,
} from 'src/common/utils/asset-extras.util';
import { Prisma } from '../generated/prisma/client';
import { CreateLightingInstallationDto } from './dto/create-lighting-installation.dto';
import { UpdateLightingInstallationDto } from './dto/update-lighting-installation.dto';
import { LightingInstallationQueryDto } from './dto/lighting-installation-query.dto';

const installationInclude = {
  lighting: true,
  room: { select: roomLocationSelect },
} as const;

@Injectable()
export class LightingInstallationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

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

  /** Adds tag, name and connectedRooms to installation rows. */
  private async decorate<T extends { id: string }>(rows: T[]) {
    if (!rows.length) return rows as any[];
    const ids = rows.map((r) => r.id);
    const tags = await lightingTags(this.prisma, ids);
    const maps = await this.prisma.$queryRaw<{ lightingInstallationId: string; id: string; name: string; roomNumber: string; floorId: string }[]>`
        SELECT m."lightingInstallationId", r."id", r."name", r."roomNumber", r."floorId"
        FROM "LightingRoomMapping" m JOIN "Room" r ON r."id" = m."roomId"
        WHERE m."lightingInstallationId" IN (${Prisma.join(ids)})`;
    return rows.map((row) => ({
      ...row,
      tag: tags.get(row.id)?.tag ?? null,
      name: tags.get(row.id)?.name ?? null,
      connectedRooms: maps
        .filter((m) => m.lightingInstallationId === row.id)
        .map(({ lightingInstallationId: _l, ...room }) => room),
    }));
  }

  /** Default tag: fitting tag + room number, made unique within the building. */
  private async defaultTag(lightingId: string, roomId: string, exceptId?: string) {
    const [lighting, room] = await Promise.all([
      this.prisma.lighting.findUnique({ where: { id: lightingId }, select: { tag: true } }),
      this.prisma.room.findUnique({ where: { id: roomId }, select: { roomNumber: true, floor: { select: { buildingId: true } } } }),
    ]);
    const base = `${lighting?.tag ?? 'L'}-${room?.roomNumber ?? ''}`;
    const used = await this.prisma.$queryRaw<{ tag: string }[]>`
      SELECT li."tag" FROM "LightingInstallation" li
      JOIN "Room" r ON r."id" = li."roomId" JOIN "Floor" f ON f."id" = r."floorId"
      WHERE f."buildingId" = ${room?.floor.buildingId ?? ''} AND li."tag" IS NOT NULL
        AND li."id" <> ${exceptId ?? ''}`;
    const taken = new Set(used.map((u) => u.tag.toLowerCase()));
    let tag = base;
    for (let n = 2; taken.has(tag.toLowerCase()); n++) tag = `${base}-${n}`;
    return tag;
  }

  async create(dto: CreateLightingInstallationDto, user: AuthenticatedUser) {
    await this.ensureLightingExists(dto.lightingId);
    const roomId = await this.roomFor(dto, user);
    for (const r of dto.connectedRoomIds ?? []) await this.tenancy.assertRoom(user, r);

    const seqNo = await getNextSeqNo(this.prisma, 'lightingInstallation');
    const created = await this.prisma.lightingInstallation.create({
      data: {
        seqNo,
        lightingId: dto.lightingId,
        roomId,
        quantity: dto.quantity,
      },
    });
    const tag = dto.tag?.trim() || (await this.defaultTag(dto.lightingId, roomId, created.id));
    await setLightingTag(this.prisma, created.id, tag, dto.name?.trim() || null);
    if (dto.connectedRoomIds)
      await setMappedRooms(this.prisma, 'lighting', created.id, dto.connectedRoomIds.filter((r) => r !== roomId));
    return this.findOne(created.id, user);
  }

  async findAll(query: LightingInstallationQueryDto, user: AuthenticatedUser) {
    const pagination = buildPrismaQuery(query, []);
    const where: Record<string, any> = {
      ...pagination.where,
      ...this.tenancy.inRoomWhere(user, query.organizationId),
    };
    applyLocationFilters(where, query);
    if (query.lightingId) where.lightingId = query.lightingId;

    const page: any = await prismaPaginate(this.prisma, this.prisma.lightingInstallation, {
      ...pagination,
      where,
      include: installationInclude,
    });
    const key = Array.isArray(page?.data) ? 'data' : Array.isArray(page?.items) ? 'items' : null;
    if (key) page[key] = await this.decorate(page[key]);
    return page;
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const installation = await this.prisma.lightingInstallation.findFirst({
      where: { id, ...this.tenancy.inRoomWhere(user) },
      include: installationInclude,
    });
    if (!installation)
      throw new NotFoundException(
        `Lighting installation with ID "${id}" not found`,
      );
    return (await this.decorate([installation]))[0];
  }

  async update(
    id: string,
    dto: UpdateLightingInstallationDto,
    user: AuthenticatedUser,
  ) {
    const current = await this.findOne(id, user);
    if (dto.lightingId) await this.ensureLightingExists(dto.lightingId);
    const roomId = dto.roomId || dto.buildingId ? await this.roomFor(dto, user) : current.roomId;
    for (const r of dto.connectedRoomIds ?? []) await this.tenancy.assertRoom(user, r);

    await this.prisma.lightingInstallation.update({
      where: { id },
      data: {
        lightingId: dto.lightingId,
        roomId,
        quantity: dto.quantity,
      },
    });
    if (dto.tag !== undefined || dto.name !== undefined)
      await setLightingTag(
        this.prisma,
        id,
        dto.tag?.trim() || current.tag || (await this.defaultTag(dto.lightingId ?? current.lightingId, roomId, id)),
        dto.name !== undefined ? dto.name.trim() || null : current.name,
      );
    else if (!current.tag)
      await setLightingTag(this.prisma, id, await this.defaultTag(dto.lightingId ?? current.lightingId, roomId, id), current.name);
    if (dto.connectedRoomIds)
      await setMappedRooms(this.prisma, 'lighting', id, dto.connectedRoomIds.filter((r) => r !== roomId));
    return this.findOne(id, user);
  }

  async getRooms(id: string, user: AuthenticatedUser) {
    await this.findOne(id, user);
    return getMappedRooms(this.prisma, 'lighting', id);
  }

  async setRooms(id: string, roomIds: string[], user: AuthenticatedUser) {
    const item = await this.findOne(id, user);
    for (const r of roomIds) await this.tenancy.assertRoom(user, r);
    await setMappedRooms(this.prisma, 'lighting', id, roomIds.filter((r) => r !== item.roomId));
    return getMappedRooms(this.prisma, 'lighting', id);
  }

  async remove(id: string, user: AuthenticatedUser) {
    await this.findOne(id, user);
    await deleteEntityData(this.prisma, id);
    return this.prisma.lightingInstallation.delete({ where: { id } });
  }

  private async ensureLightingExists(id: string) {
    const lighting = await this.prisma.lighting.findUnique({ where: { id } });
    if (!lighting)
      throw new NotFoundException(`Lighting with ID "${id}" not found`);
    if (!lighting.isActive)
      throw new NotFoundException(`Lighting with ID "${id}" is inactive`);
    return lighting;
  }
}
