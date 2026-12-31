import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { Permissions, AnyPermission } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { UtilityDataService } from './utility-data.service';

/**
 * Utility data per building:
 *   emission-factors · tariffs · bills · calibrations · benchmarks
 *
 * GET    /utility-data?buildingId=…               everything for the building
 * GET    /utility-data/:type?buildingId=…
 * POST   /utility-data/:type                       { buildingId, …fields }
 * POST   /utility-data/:type/import                { buildingId, mode: APPEND|REPLACE, rows: [...] }
 * PATCH  /utility-data/:type/:id
 * DELETE /utility-data/:type/:id
 * PATCH  /utility-data/areas/:buildingId           { tenantArea, landlordArea }
 */
@Controller('utility-data')
export class UtilityDataController {
  constructor(private readonly service: UtilityDataService) {}

  @Get()
  @Permissions(PermissionsList.DATA_READ)
  summary(
    @Query('buildingId') buildingId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.summary(user, buildingId);
  }

  @Patch('areas/:buildingId')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.UTILITY_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  areas(
    @Param('buildingId') buildingId: string,
    @Body() body: { tenantArea?: unknown; landlordArea?: unknown },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateAreas(user, buildingId, body);
  }

  @Get(':type')
  @Permissions(PermissionsList.DATA_READ)
  list(
    @Param('type') type: string,
    @Query('buildingId') buildingId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.list(user, type, buildingId);
  }

  @Post(':type/import')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.UTILITY_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  import(
    @Param('type') type: string,
    @Body()
    body: {
      buildingId?: string;
      mode?: string;
      rows?: Record<string, unknown>[];
      dryRun?: boolean;
    },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.import(user, type, body);
  }

  @Post(':type')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.UTILITY_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  create(
    @Param('type') type: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.create(user, type, body);
  }

  @Patch(':type/:id')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.UTILITY_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  update(
    @Param('type') type: string,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(user, type, id, body);
  }

  @Delete(':type/:id')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.UTILITY_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  remove(
    @Param('type') type: string,
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.remove(user, type, id);
  }
}
