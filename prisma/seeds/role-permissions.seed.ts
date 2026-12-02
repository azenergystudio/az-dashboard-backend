import { PrismaClient } from '../../src/generated/prisma/client';
import { PermissionsList as P } from '../../src/auth/constants/permissions';
import { ROLES } from './constants';

/**
 * Read access every signed-in user of an organization needs for the dashboard,
 * energy pages, floor plan and alerts. Data is still limited to their own
 * organization by the API.
 */
const VIEWER_PERMISSIONS: string[] = [
  P.BUILDINGS_READ,
  P.FLOORS_READ,
  P.ROOMS_READ,
  P.DEVICES_READ,
  P.DEVICE_TYPES_READ,
  P.EQUIPMENTS_READ,
  P.EQUIPMENT_TYPES_READ,
  P.SENSORS_READ,
  P.LIGHTING_READ,
  P.LIGHTING_INSTALLATIONS_READ,
  P.PARAMETERS_READ,
  P.DATA_READ,
  P.PARAMETER_TEMPLATES_READ,
  P.REPORTS_READ,
  P.AI_CHAT,
];

/**
 * Baseline for organization admins: read access only (viewer + the user list).
 * Everything else (add / edit / delete users, floors, devices, imports …) is
 * granted PER PERSON by a super admin on the User Permissions page, so
 * Client A's admin and Client B's admin can differ.
 */
const ORGANIZATION_ADMIN_PERMISSIONS: string[] = [
  ...VIEWER_PERMISSIONS,
  P.USERS_READ,
];

async function assign(
  prisma: PrismaClient,
  roleName: string,
  names: string[] | 'ALL',
) {
  const role = await prisma.role.findUnique({ where: { name: roleName } });
  if (!role) return;

  const permissions = await prisma.permission.findMany(
    names === 'ALL' ? undefined : { where: { name: { in: names } } },
  );

  for (const permission of permissions) {
    await prisma.rolePermission.upsert({
      where: {
        roleId_permissionId: { roleId: role.id, permissionId: permission.id },
      },
      update: {},
      create: { roleId: role.id, permissionId: permission.id },
    });
  }
}

export async function seedRolePermissions(prisma: PrismaClient) {
  await assign(prisma, ROLES.SUPER_ADMIN, 'ALL');
  await assign(
    prisma,
    ROLES.ORGANIZATION_ADMIN,
    ORGANIZATION_ADMIN_PERMISSIONS,
  );
  await assign(prisma, ROLES.USER, VIEWER_PERMISSIONS);

  console.log('✅ Role Permissions Seeded');
}
