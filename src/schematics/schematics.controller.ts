import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';

import { AnyPermission } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { SaveSchematicInput, SchematicsService } from './schematics.service';

@Controller('schematics')
export class SchematicsController {
  constructor(private readonly service: SchematicsService) {}

  @Get()
  @AnyPermission(PermissionsList.FLOORS_READ, PermissionsList.SCHEMATICS_READ)
  list(@Query('buildingId') buildingId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.list(user, buildingId);
  }

  @Get('targets')
  @AnyPermission(PermissionsList.FLOORS_READ, PermissionsList.SCHEMATICS_READ)
  targets(@Query('buildingId') buildingId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.targets(user, buildingId);
  }

  @Get(':id')
  @AnyPermission(PermissionsList.FLOORS_READ, PermissionsList.SCHEMATICS_READ)
  get(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.get(user, id);
  }

  @Post()
  @AnyPermission(PermissionsList.FLOORS_UPDATE, PermissionsList.SCHEMATICS_CREATE)
  create(@Body() body: SaveSchematicInput, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(user, body ?? {});
  }

  @Patch(':id')
  @AnyPermission(PermissionsList.FLOORS_UPDATE, PermissionsList.SCHEMATICS_UPDATE)
  update(@Param('id') id: string, @Body() body: SaveSchematicInput, @CurrentUser() user: AuthenticatedUser) {
    return this.service.update(user, id, body ?? {});
  }

  @Delete(':id')
  @AnyPermission(PermissionsList.FLOORS_UPDATE, PermissionsList.SCHEMATICS_DELETE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.remove(user, id);
  }
}
