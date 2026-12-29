import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';

import { Permissions, SuperAdminOnly } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ResourceTypesService, SaveResourceTypeInput } from './resource-types.service';

/**
 * Resource types (Water, Waste, CO2 …). Each active type gets a dashboard card
 * and a page in the app. Reading is open to signed-in users; changes are super admin only.
 */
@Controller()
export class ResourceTypesController {
  constructor(private readonly service: ResourceTypesService) {}

  @Get('resource-types')
  list(@Query('all') all?: string) {
    return this.service.list(all === 'true');
  }

  /** { water: true, waste: false, … } for a building. */
  @Get('resource-types/presence')
  @Permissions(PermissionsList.DATA_READ)
  presence(@Query('buildingId') buildingId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.presence(user, buildingId);
  }

  @Post('resource-types')
  @SuperAdminOnly()
  create(@Body() body: SaveResourceTypeInput) {
    return this.service.create(body ?? {});
  }

  @Patch('resource-types/:id')
  @SuperAdminOnly()
  update(@Param('id') id: string, @Body() body: SaveResourceTypeInput) {
    return this.service.update(id, body ?? {});
  }

  @Delete('resource-types/:id')
  @SuperAdminOnly()
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }

  /** Days that have data, for calendars: GET /data-days?buildingId&scope=energy|resource|entity|building&key&entityId&source=live|model */
  @Get('data-days')
  @Permissions(PermissionsList.DATA_READ)
  days(@Query() q: Record<string, string>, @CurrentUser() user: AuthenticatedUser) {
    return this.service.days(user, q);
  }
}
