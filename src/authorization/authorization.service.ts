import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Catalogs shared by every organization in one database. Changing them would
 * affect other organizations, so these may only be held by users whose
 * organization runs on its own (DEDICATED) database. Super admins are not
 * affected (they bypass permission checks).
 */
const SHARED_CATALOGS = ['device-types', 'equipment-types', 'parameters', 'lighting', 'parameter-templates'];
export const SHARED_CATALOG_WRITE = new Set(
  SHARED_CATALOGS.flatMap((c) => ['create', 'update', 'delete'].map((a) => `${c}.${a}`)),
);

@Injectable()
export class AuthorizationService {
  constructor(private readonly prisma: PrismaService) {}

  /** Role permissions + permissions granted to this individual user. */
  async getPermissions(userId: string, roleId: string): Promise<Set<string>> {
    if (!userId || !roleId) {
      // Never query with an undefined id: Prisma would drop the filter.
      return new Set();
    }

    const [rolePermissions, userPermissions] = await Promise.all([
      this.prisma.rolePermission.findMany({
        where: { roleId, permission: { isActive: true } },
        select: { permission: { select: { name: true } } },
      }),
      this.prisma.userPermission.findMany({
        where: { userId, permission: { isActive: true } },
        select: { permission: { select: { name: true } } },
      }),
    ]);

    const permissions = new Set<string>();
    rolePermissions.forEach((item) => permissions.add(item.permission.name));
    userPermissions.forEach((item) => permissions.add(item.permission.name));

    if ([...permissions].some((p) => SHARED_CATALOG_WRITE.has(p)) && !(await this.ownsDatabase(userId))) {
      for (const p of SHARED_CATALOG_WRITE) permissions.delete(p);
    }
    return permissions;
  }

  /** True when the user's organization runs on its own database. */
  async ownsDatabase(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { organization: { select: { databaseMode: true } } },
    });
    return user?.organization?.databaseMode === 'DEDICATED';
  }
}
