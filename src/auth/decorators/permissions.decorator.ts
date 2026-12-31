import { SetMetadata } from '@nestjs/common';

export const PERMISSIONS_KEY = 'permissions';
export const SUPER_ADMIN_ONLY_KEY = 'superAdminOnly';

/** Every listed permission is required (super admins always pass). */
export const Permissions = (...permissions: string[]) =>
  SetMetadata(PERMISSIONS_KEY, permissions);

export const ANY_PERMISSIONS_KEY = 'anyPermissions';
/** At least one of the listed permissions is required (super admins always pass). */
export const AnyPermission = (...permissions: string[]) => SetMetadata(ANY_PERMISSIONS_KEY, permissions);

/** Platform-level actions: organizations, deployments, permission assignment. */
export const SuperAdminOnly = () => SetMetadata(SUPER_ADMIN_ONLY_KEY, true);
