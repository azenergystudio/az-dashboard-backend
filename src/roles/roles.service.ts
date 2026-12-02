import { Injectable } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { ROLE_NAMES, isSuperAdmin } from 'src/tenancy/tenancy.service';
import { ORG_ADMIN_ASSIGNABLE_ROLES } from 'src/users/users.service';

@Injectable()
export class RolesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Roles the current user may assign when creating a user.
   * Super admin: SUPER_ADMIN, ORGANIZATION_ADMIN, USER.
   * Organization admin: USER to create (see ORG_ADMIN_ASSIGNABLE_ROLES), and
   * ORGANIZATION_ADMIN to promote an existing user.
   */
  async findAssignable(user: AuthenticatedUser) {
    // Organization admins also see ORGANIZATION_ADMIN, but only to promote an
    // existing user (canCreate = false); they create User accounts only.
    const allowed = isSuperAdmin(user)
      ? [ROLE_NAMES.SUPER_ADMIN, ROLE_NAMES.ORGANIZATION_ADMIN, ROLE_NAMES.USER]
      : user.roleName === ROLE_NAMES.ORGANIZATION_ADMIN
        ? [
            ...new Set([
              ...ORG_ADMIN_ASSIGNABLE_ROLES,
              ROLE_NAMES.ORGANIZATION_ADMIN,
            ]),
          ]
        : [];

    const roles = await this.prisma.role.findMany({
      where: { isActive: true, name: { in: allowed } },
      select: { id: true, name: true, description: true },
    });

    const order = [
      ROLE_NAMES.SUPER_ADMIN,
      ROLE_NAMES.ORGANIZATION_ADMIN,
      ROLE_NAMES.USER,
    ] as string[];
    roles.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));

    return {
      data: roles.map((role) => ({
        ...role,
        requiresOrganization: role.name !== ROLE_NAMES.SUPER_ADMIN,
        canCreate:
          isSuperAdmin(user) || ORG_ADMIN_ASSIGNABLE_ROLES.includes(role.name),
      })),
    };
  }
}
