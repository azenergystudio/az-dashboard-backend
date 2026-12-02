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

  async create(dto: CreateLightingInstallationDto, user: AuthenticatedUser) {
    await this.ensureLightingExists(dto.lightingId);
    await this.tenancy.assertRoom(user, dto.roomId);

    const seqNo = await getNextSeqNo(this.prisma, 'lightingInstallation');
    return this.prisma.lightingInstallation.create({
      data: {
        seqNo,
        lightingId: dto.lightingId,
        roomId: dto.roomId,
        quantity: dto.quantity,
      },
      include: installationInclude,
    });
  }

  async findAll(query: LightingInstallationQueryDto, user: AuthenticatedUser) {
    const pagination = buildPrismaQuery(query, []);
    const where: Record<string, any> = {
      ...pagination.where,
      ...this.tenancy.inRoomWhere(user, query.organizationId),
    };
    applyLocationFilters(where, query);
    if (query.lightingId) where.lightingId = query.lightingId;

    return prismaPaginate(this.prisma, this.prisma.lightingInstallation, {
      ...pagination,
      where,
      include: installationInclude,
    });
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
    return installation;
  }

  async update(
    id: string,
    dto: UpdateLightingInstallationDto,
    user: AuthenticatedUser,
  ) {
    await this.findOne(id, user);
    if (dto.lightingId) await this.ensureLightingExists(dto.lightingId);
    if (dto.roomId) await this.tenancy.assertRoom(user, dto.roomId);

    return this.prisma.lightingInstallation.update({
      where: { id },
      data: {
        lightingId: dto.lightingId,
        roomId: dto.roomId,
        quantity: dto.quantity,
      },
      include: installationInclude,
    });
  }

  async remove(id: string, user: AuthenticatedUser) {
    await this.findOne(id, user);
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
