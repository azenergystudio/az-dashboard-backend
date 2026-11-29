import { Controller, Get } from '@nestjs/common';

import { RolesService } from './roles.service';
import { Permissions } from 'src/auth/decorators/permissions.decorator';
import { PermissionsList } from 'src/auth/constants/permissions';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

@Controller('roles')
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  /** Roles for the "Create user" dropdown, filtered by what the caller may assign. */
  @Get()
  @Permissions(PermissionsList.USERS_CREATE)
  findAll(@CurrentUser() user: AuthenticatedUser) {
    return this.rolesService.findAssignable(user);
  }
}
