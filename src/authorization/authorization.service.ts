import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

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
    return permissions;
  }
}
