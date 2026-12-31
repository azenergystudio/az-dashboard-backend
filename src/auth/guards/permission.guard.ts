import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  ANY_PERMISSIONS_KEY,
  PERMISSIONS_KEY,
  SUPER_ADMIN_ONLY_KEY,
} from '../decorators/permissions.decorator';
import { AuthorizationService } from 'src/authorization/authorization.service';
import { AuthenticatedUser } from '../interfaces/authenticated-user.interface';
import { ROLE_NAMES } from 'src/tenancy/tenancy.service';

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authorizationService: AuthorizationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];

    const superAdminOnly = this.reflector.getAllAndOverride<boolean>(
      SUPER_ADMIN_ONLY_KEY,
      targets,
    );
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      PERMISSIONS_KEY,
      targets,
    );

    const anyPermissions = this.reflector.getAllAndOverride<string[]>(
      ANY_PERMISSIONS_KEY,
      targets,
    );

    if (!superAdminOnly && !requiredPermissions?.length && !anyPermissions?.length) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user as AuthenticatedUser | undefined;

    if (!user) {
      throw new ForbiddenException();
    }

    // Super admins hold every permission by role.
    if (user.roleName === ROLE_NAMES.SUPER_ADMIN) {
      return true;
    }

    if (superAdminOnly) {
      throw new ForbiddenException(
        'Only a super admin can perform this action.',
      );
    }

    // NOTE: previously this read `user.sub`, which the JWT strategy never set.
    // Prisma treats `userId: undefined` as "no filter", so every user received
    // the union of ALL users' individual permissions.
    const permissionSet = await this.authorizationService.getPermissions(
      user.id,
      user.roleId,
    );

    const hasPermission =
      (requiredPermissions ?? []).every((permission) => permissionSet.has(permission)) &&
      (!anyPermissions?.length || anyPermissions.some((permission) => permissionSet.has(permission)));

    if (!hasPermission) {
      throw new ForbiddenException('Insufficient permissions.');
    }

    return true;
  }
}
