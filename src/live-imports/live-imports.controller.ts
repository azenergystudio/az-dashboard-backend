import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';

import { AnyPermission } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { LiveImportDto, LiveResolveDto } from './dto/live-import.dto';
import { LiveImportsService } from './live-imports.service';

/**
 * Live data from CSV (gap filling).
 * POST /live-imports                     upload (or a further part with batchId)
 * GET  /live-imports?buildingId=…        import history
 * GET  /live-imports/:id                 summary + conflicts per day
 * GET  /live-imports/:id/conflicts       individual conflicts
 * POST /live-imports/:id/resolve         super admin: KEEP_LIVE | USE_CSV
 * POST /live-imports/:id/approve         super admin: mark as checked
 * POST /live-imports/:id/revert          super admin: undo the import
 */
@Controller('live-imports')
export class LiveImportsController {
  constructor(private readonly service: LiveImportsService) {}

  @Post()
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.LIVE_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  upload(@Body() dto: LiveImportDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.upload(user, dto);
  }

  @Get()
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.LIVE_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  list(
    @Query('buildingId') buildingId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.list(user, buildingId || undefined);
  }

  @Get(':id')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.LIVE_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  detail(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.detail(user, id);
  }

  @Get(':id/conflicts')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.LIVE_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  conflicts(
    @Param('id') id: string,
    @Query() query: Record<string, string>,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.conflicts(user, id, query);
  }

  @Post(':id/resolve')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.LIVE_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  resolve(
    @Param('id') id: string,
    @Body() dto: LiveResolveDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.resolve(user, id, dto);
  }

  @Post(':id/approve')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.LIVE_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  approve(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.approve(user, id);
  }

  @Post(':id/revert')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.LIVE_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  revert(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.revert(user, id);
  }
}
