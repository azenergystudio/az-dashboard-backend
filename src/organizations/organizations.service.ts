import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { SupportAccessService } from '../support/support-access.service';
import { PrismaService } from '../prisma/prisma.service';
import { buildPrismaQuery } from '../common/utils/prisma-query.util';
import { paginate } from '../common/utils/pagination.util';
import { getNextSeqNo } from 'src/common/utils/sequence.util';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { isSuperAdmin } from 'src/tenancy/tenancy.service';
import { DatabaseMode } from '../generated/prisma/client';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { OrganizationQueryDto } from './dto/organization-query.dto';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { DatabaseProvisioningService } from './database-provisioning.service';

const organizationInclude = {
  _count: { select: { users: true, buildings: true } },
} as const;

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provisioning: DatabaseProvisioningService,
    private readonly supportAccess: SupportAccessService,
  ) {}

  private generateSlug(name: string) {
    return name
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^\w-]/g, '')
      .replace(/-+/g, '-');
  }

  private defaultDatabaseName(slug: string) {
    return `az_org_${slug.replace(/-/g, '_')}`.slice(0, 63);
  }

  private async uniqueSlug(name: string, exceptId?: string) {
    const base = this.generateSlug(name) || 'organization';
    let slug = base;
    for (let i = 2; ; i++) {
      const existing = await this.prisma.organization.findFirst({
        where: { slug, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
        select: { id: true },
      });
      if (!existing) return slug;
      slug = `${base}-${i}`;
    }
  }

  async create(dto: CreateOrganizationDto) {
    const name = dto.name.trim();
    const email = dto.email?.trim().toLowerCase();

    if (await this.prisma.organization.findFirst({ where: { name } })) {
      throw new ConflictException('Organization name already exists');
    }
    if (
      email &&
      (await this.prisma.organization.findFirst({ where: { email } }))
    ) {
      throw new ConflictException('Organization email already exists');
    }

    const slug = await this.uniqueSlug(name);
    const databaseMode = dto.databaseMode ?? DatabaseMode.SHARED;
    const databaseName =
      databaseMode === DatabaseMode.DEDICATED
        ? (dto.databaseName ?? this.defaultDatabaseName(slug))
        : null;

    if (
      databaseName &&
      (await this.prisma.organization.findFirst({ where: { databaseName } }))
    ) {
      throw new ConflictException(
        'Another organization already uses this database name',
      );
    }

    const seqNo = await getNextSeqNo(this.prisma, 'organization');
    const organization = await this.prisma.organization.create({
      data: {
        seqNo,
        name,
        email,
        phone: dto.phone,
        address: dto.address,
        logo: dto.logo ?? null,
        useOwnBranding: Boolean(dto.useOwnBranding),
        reportBranding: Boolean(dto.reportBranding),
        arabicEnabled: Boolean(dto.arabicEnabled),
        brandName: dto.brandName?.trim() || null,
        theme: dto.theme?.toLowerCase() || null,
        slug,
        ...(dto.copySuperAdmins !== undefined
          ? { copySuperAdmins: dto.copySuperAdmins }
          : {}),
        databaseMode,
        databaseName,
        databaseStatus:
          databaseMode === DatabaseMode.DEDICATED ? 'NOT_PROVISIONED' : null,
        copySuperAdmins: dto.copySuperAdmins ?? true,
      },
      include: organizationInclude,
    });
    await this.saveWebBranding(organization.id, dto);

    // Create the dedicated database right away. A failure is recorded on the
    // organization (databaseStatus=FAILED) and can be retried from the UI.
    if (databaseMode === DatabaseMode.DEDICATED) {
      const result = await this.provisionDatabase(organization.id).catch(
        (error: Error) => ({
          error: error.message,
        }),
      );
      const refreshed = await this.prisma.organization.findUniqueOrThrow({
        where: { id: organization.id },
        include: organizationInclude,
      });
      return { ...refreshed, provisioning: result };
    }

    return organization;
  }

  async findAll(query: OrganizationQueryDto, user: AuthenticatedUser) {
    const prismaQuery = buildPrismaQuery(query, ['name', 'email', 'phone']);
    const where: Record<string, any> = { ...prismaQuery.where };
    if (!isSuperAdmin(user)) where.id = user.organizationId ?? '__none__';
    if (query.isActive !== undefined) where.isActive = query.isActive;

    const [data, total] = await this.prisma.$transaction([
      this.prisma.organization.findMany({
        ...prismaQuery,
        where,
        include: organizationInclude,
      }),
      this.prisma.organization.count({ where }),
    ]);
    // Super admins see every organization, with a flag when support access is off.
    const locked = isSuperAdmin(user)
      ? await this.supportAccess.lockedOrganizationIds()
      : [];
    return paginate(
      data.map((organization) => ({
        ...organization,
        supportLocked: locked.includes(organization.id),
      })),
      total,
      query.page,
      query.limit,
    );
  }

  async findOne(id: string, user?: AuthenticatedUser) {
    if (user && !isSuperAdmin(user) && user.organizationId !== id) {
      throw new NotFoundException('Organization not found');
    }
    if (user && isSuperAdmin(user))
      await this.supportAccess.assertSuperAdminMayOpen(id);
    const organization = await this.prisma.organization.findUnique({
      where: { id },
      include: organizationInclude,
    });
    if (!organization) throw new NotFoundException('Organization not found');
    return organization;
  }

  async update(id: string, dto: UpdateOrganizationDto) {
    await this.supportAccess.assertSuperAdminMayOpen(id);
    const current = await this.findOne(id);
    const name = dto.name?.trim();
    const email = dto.email?.trim().toLowerCase();

    if (
      name &&
      (await this.prisma.organization.findFirst({
        where: { name, NOT: { id } },
      }))
    ) {
      throw new ConflictException('Organization name already exists');
    }
    if (
      email &&
      (await this.prisma.organization.findFirst({
        where: { email, NOT: { id } },
      }))
    ) {
      throw new ConflictException('Organization email already exists');
    }

    // Switching storage mode after a dedicated database exists would orphan it.
    if (
      dto.databaseMode &&
      dto.databaseMode !== current.databaseMode &&
      current.databaseStatus &&
      current.databaseStatus !== 'NOT_PROVISIONED' &&
      current.databaseStatus !== 'FAILED'
    ) {
      throw new BadRequestException(
        'The dedicated database is already provisioned; the storage mode can no longer be changed here.',
      );
    }

    const databaseMode = dto.databaseMode ?? current.databaseMode;
    const databaseName =
      databaseMode === DatabaseMode.DEDICATED
        ? (dto.databaseName ??
          current.databaseName ??
          this.defaultDatabaseName(current.slug))
        : null;

    const updated = await this.prisma.organization.update({
      where: { id },
      data: {
        ...(name ? { name, slug: await this.uniqueSlug(name, id) } : {}),
        ...(email !== undefined ? { email } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
        ...(dto.address !== undefined ? { address: dto.address } : {}),
        ...(dto.logo !== undefined ? { logo: dto.logo } : {}),
        ...(dto.useOwnBranding !== undefined
          ? { useOwnBranding: dto.useOwnBranding }
          : {}),
        ...(dto.reportBranding !== undefined
          ? { reportBranding: dto.reportBranding }
          : {}),
        ...(dto.arabicEnabled !== undefined
          ? { arabicEnabled: dto.arabicEnabled }
          : {}),
        ...(dto.brandName !== undefined
          ? { brandName: dto.brandName?.trim() || null }
          : {}),
        ...(dto.theme !== undefined
          ? { theme: dto.theme?.toLowerCase() || null }
          : {}),
        databaseMode,
        databaseName,
        databaseStatus:
          databaseMode === DatabaseMode.DEDICATED
            ? (current.databaseStatus ?? 'NOT_PROVISIONED')
            : null,
      },
      include: organizationInclude,
    });
    return { ...updated, ...(await this.saveWebBranding(id, dto)) };
  }

  /**
   * Browser-tab icon and title (raw SQL, so it works before the Prisma client is
   * regenerated). Returns the stored values.
   */
  private async saveWebBranding(id: string, dto: { webIcon?: string | null; webTitle?: string | null }) {
    if (dto.webIcon !== undefined) await this.prisma.$executeRaw`UPDATE "Organization" SET "webIcon" = ${dto.webIcon ?? null} WHERE "id" = ${id}`;
    if (dto.webTitle !== undefined) await this.prisma.$executeRaw`UPDATE "Organization" SET "webTitle" = ${dto.webTitle?.trim() || null} WHERE "id" = ${id}`;
    const [row] = await this.prisma.$queryRaw<{ webIcon: string | null; webTitle: string | null }[]>`SELECT "webIcon", "webTitle" FROM "Organization" WHERE "id" = ${id}`;
    return row ?? { webIcon: null, webTitle: null };
  }

  /**
   * Deactivate (default) or, with permanent = true, delete the record and
   * everything that depends on it. A permanent delete cannot be undone.
   */
  async remove(id: string, permanent = false) {
    await this.supportAccess.assertSuperAdminMayOpen(id);
    await this.findOne(id);
    if (permanent)
      return this.prisma.organization
        .delete({ where: { id } })
        .then(() => ({ id, deleted: true }));
    return this.prisma.organization.update({
      where: { id },
      data: { isActive: false },
    });
  }

  // ---------------------------------------------------------------- database

  private async getDedicated(id: string) {
    const organization = await this.findOne(id);
    if (
      organization.databaseMode !== DatabaseMode.DEDICATED ||
      !organization.databaseName
    ) {
      throw new BadRequestException(
        'This organization uses the shared database. Switch it to DEDICATED first.',
      );
    }
    return { ...organization, databaseName: organization.databaseName };
  }

  async provisionDatabase(id: string) {
    const organization = await this.getDedicated(id);
    try {
      const result = await this.provisioning.provision(
        organization.databaseName,
        organization.id,
        organization.copySuperAdmins,
      );
      await this.prisma.organization.update({
        where: { id },
        data: {
          databaseStatus: 'PROVISIONED',
          databaseProvisionedAt: new Date(),
          databaseLastError: null,
        },
      });
      return result;
    } catch (error) {
      await this.prisma.organization.update({
        where: { id },
        data: {
          databaseStatus: 'FAILED',
          databaseLastError: (error as Error).message.slice(0, 1000),
        },
      });
      throw new BadRequestException(
        `Database provisioning failed: ${(error as Error).message}`,
      );
    }
  }

  async syncDatabase(id: string) {
    const organization = await this.getDedicated(id);
    if (
      !organization.databaseStatus ||
      ['NOT_PROVISIONED', 'FAILED'].includes(organization.databaseStatus)
    ) {
      await this.provisionDatabase(id);
    }
    try {
      const result = await this.provisioning.syncOrganization(
        organization.databaseName,
        organization.id,
        organization.copySuperAdmins,
      );
      await this.prisma.organization.update({
        where: { id },
        data: {
          databaseStatus: 'SYNCED',
          databaseSyncedAt: new Date(),
          databaseLastError: null,
        },
      });
      return result;
    } catch (error) {
      await this.prisma.organization.update({
        where: { id },
        data: { databaseLastError: (error as Error).message.slice(0, 1000) },
      });
      throw new BadRequestException(
        `Database sync failed: ${(error as Error).message}`,
      );
    }
  }
}
