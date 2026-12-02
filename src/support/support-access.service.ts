import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';

const CACHE_MS = 10_000;

/**
 * Support access lets a client keep the platform team (super admins) out of
 * their organization until they switch support on.
 *
 * - A super admin gives an organization admin "support control"
 *   (User.supportControl) when creating or editing them.
 * - As long as at least one active organization admin of an organization holds
 *   support control, the organization is LOCKED for super admins, unless support
 *   access is switched on (Organization.supportAccessEnabled, optionally until a
 *   time).
 * - Locked organizations are left out of every list a super admin sees, and
 *   opening one of their records answers 403 (see TenancyService).
 */
@Injectable()
export class SupportAccessService {
  private cache: { at: number; ids: string[] } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  invalidate() {
    this.cache = null;
  }

  /** Organizations a super admin may not open right now. */
  async lockedOrganizationIds(): Promise<string[]> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS)
      return this.cache.ids;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT o."id" FROM "Organization" o
      WHERE EXISTS (
              SELECT 1 FROM "User" u JOIN "Role" r ON r."id" = u."roleId"
              WHERE u."organizationId" = o."id" AND u."supportControl" = true AND u."isActive" = true AND r."name" = 'ORGANIZATION_ADMIN')
        AND NOT (o."supportAccessEnabled" = true AND (o."supportAccessUntil" IS NULL OR o."supportAccessUntil" > NOW()))`;
    this.cache = { at: Date.now(), ids: rows.map((row) => row.id) };
    return this.cache.ids;
  }

  /** Status shown to the organization admin (and on Support → Support access). */
  async status(organizationId: string) {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        id: true,
        name: true,
        supportAccessEnabled: true,
        supportAccessUntil: true,
        supportAccessChangedAt: true,
        supportAccessChangedBy: true,
      },
    });
    if (!organization) throw new BadRequestException('Organization not found.');
    const controllers = await this.prisma.user.findMany({
      where: {
        organizationId,
        supportControl: true,
        isActive: true,
        role: { name: 'ORGANIZATION_ADMIN' },
      },
      select: { id: true, name: true, email: true },
      orderBy: { name: 'asc' },
    });
    const open =
      organization.supportAccessEnabled &&
      (!organization.supportAccessUntil ||
        organization.supportAccessUntil.getTime() > Date.now());
    return {
      organizationId: organization.id,
      organizationName: organization.name,
      /** false = nobody holds support control, so super admins always have access. */
      controlled: controllers.length > 0,
      open,
      until: open ? organization.supportAccessUntil : null,
      changedAt: organization.supportAccessChangedAt,
      changedBy: organization.supportAccessChangedBy,
      controllers,
    };
  }

  /** The signed-in organization admin's own organization. */
  async myStatus(user: AuthenticatedUser) {
    if (!user.organizationId)
      throw new ForbiddenException(
        'Your account is not assigned to an organization.',
      );
    const status = await this.status(user.organizationId);
    const me = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { supportControl: true },
    });
    return {
      ...status,
      canSwitch:
        Boolean(me?.supportControl) && user.roleName === 'ORGANIZATION_ADMIN',
    };
  }

  /** Switch support access on (optionally for a number of hours) or off. */
  async setAccess(
    user: AuthenticatedUser,
    enabled: boolean,
    hours?: number | null,
  ) {
    const me = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: {
        supportControl: true,
        name: true,
        organizationId: true,
        role: { select: { name: true } },
      },
    });
    if (
      !me?.supportControl ||
      me.role.name !== 'ORGANIZATION_ADMIN' ||
      !me.organizationId
    ) {
      throw new ForbiddenException(
        'Only an organization admin with support control can switch support access.',
      );
    }
    const until =
      enabled && hours ? new Date(Date.now() + hours * 3_600_000) : null;
    await this.prisma.organization.update({
      where: { id: me.organizationId },
      data: {
        supportAccessEnabled: enabled,
        supportAccessUntil: until,
        supportAccessChangedAt: new Date(),
        supportAccessChangedBy: me.name,
      },
    });
    this.invalidate();
    return this.myStatus(user);
  }

  /** Every organization with its support status (super admin overview). */
  async overview() {
    const organizations = await this.prisma.organization.findMany({
      select: { id: true },
      orderBy: { name: 'asc' },
    });
    return Promise.all(
      organizations.map((organization) => this.status(organization.id)),
    );
  }

  /** Throws when a super admin tries to open a locked organization. */
  async assertSuperAdminMayOpen(organizationId: string | null | undefined) {
    if (!organizationId) return;
    const locked = await this.lockedOrganizationIds();
    if (locked.includes(organizationId)) throw supportLockedError();
  }
}

export function supportLockedError() {
  return new ForbiddenException({
    statusCode: 403,
    error: 'SupportAccessOff',
    message:
      'Support access is switched off for this organization. Ask its organization admin to switch on "Support access".',
  });
}
