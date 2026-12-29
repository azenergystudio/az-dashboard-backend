import { createDefaultSensors } from '../common/utils/asset-extras.util';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { PrismaService } from 'src/prisma/prisma.service';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { buildPrismaQuery } from 'src/common/utils/prisma-query.util';
import { prismaPaginate } from 'src/common/utils/prisma-pagination';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { TenancyService, isSuperAdmin } from 'src/tenancy/tenancy.service';
import { CreateBuildingDto } from './dtos/create-building.dto';
import { BuildingQueryDto } from './dtos/building-query.dto';
import { UpdateBuildingDto } from './dtos/update-building.dto';

const buildingInclude = {
  organization: { select: { id: true, name: true, reportBranding: true } },
  _count: { select: { floors: true } },
} as const;

@Injectable()
export class BuildingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenancy: TenancyService,
  ) {}

  async create(dto: CreateBuildingDto, user: AuthenticatedUser) {
    const organizationId = await this.tenancy.requireOrganizationId(
      user,
      dto.organizationId,
    );
    const name = dto.name.trim();

    const exists = await this.prisma.building.findFirst({
      where: { organizationId, name },
    });
    if (exists)
      throw new ConflictException(
        'A building with this name already exists in the organization.',
      );

    const seqNo = await getNextSeqNo(this.prisma, 'building');
    const building = await this.prisma.building.create({
      data: { ...dto, name, organizationId, seqNo },
      include: buildingInclude,
    });
    // By default every user of the organization sees a new building; admins can untick it later.
    await this.prisma.$executeRaw`
      INSERT INTO "UserBuilding" ("userId", "buildingId")
      SELECT u.id, ${building.id} FROM "User" u JOIN "Role" r ON r.id = u."roleId"
      WHERE r.name = 'USER' AND u."organizationId" = ${organizationId}
      ON CONFLICT DO NOTHING`;
    // Every building starts with a MISC room and the default sensors (occupancy, daylight, RH).
    await createDefaultSensors(this.prisma, building.id);
    return building;
  }

  async findAll(query: BuildingQueryDto, user: AuthenticatedUser) {
    const prismaQuery = buildPrismaQuery(query, [
      'name',
      'description',
      'buildingType',
    ]);
    const where: Record<string, any> = {
      ...prismaQuery.where,
      ...this.tenancy.buildingWhere(user, query.organizationId),
    };
    if (query.isActive !== undefined) where.isActive = query.isActive;

    return prismaPaginate(this.prisma, this.prisma.building, {
      ...prismaQuery,
      where,
      include: buildingInclude,
    });
  }

  async findOne(id: string, user: AuthenticatedUser) {
    const building = await this.prisma.building.findFirst({
      where: { id, ...this.tenancy.buildingWhere(user) },
      include: buildingInclude,
    });
    if (!building) throw new NotFoundException('Building not found');
    return building;
  }

  async update(id: string, dto: UpdateBuildingDto, user: AuthenticatedUser) {
    const current = await this.findOne(id, user);

    // Only a super admin may move a building to another organization.
    const organizationId =
      isSuperAdmin(user) && dto.organizationId
        ? dto.organizationId
        : current.organizationId;
    if (organizationId !== current.organizationId) {
      await this.tenancy.requireOrganizationId(user, organizationId);
    }

    const name = dto.name?.trim();
    if (name || organizationId !== current.organizationId) {
      const exists = await this.prisma.building.findFirst({
        where: { organizationId, name: name ?? current.name, NOT: { id } },
      });
      if (exists)
        throw new ConflictException(
          'A building with this name already exists in the organization.',
        );
    }

    const { organizationId: _ignored, ...rest } = dto;
    return this.prisma.building.update({
      where: { id },
      data: { ...rest, ...(name ? { name } : {}), organizationId },
      include: buildingInclude,
    });
  }

  /**
   * Deactivate (default) or, with permanent = true, delete the record and
   * everything that depends on it. A permanent delete cannot be undone.
   */
  async remove(id: string, user: AuthenticatedUser, permanent = false) {
    await this.findOne(id, user);
    if (permanent)
      await this.tenancy.assertMayDeletePermanently(user, { buildingId: id });
    if (permanent)
      return this.prisma.building
        .delete({ where: { id } })
        .then(() => ({ id, deleted: true }));
    return this.prisma.building.update({
      where: { id },
      data: { isActive: false },
    });
  }
}
