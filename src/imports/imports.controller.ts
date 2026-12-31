import { Body, Controller, Get, Post, Query } from '@nestjs/common';

import { ImportsService } from './imports.service';
import { ImportRequestDto } from './dto/import-request.dto';
import { AnyPermission, SuperAdminOnly } from '../auth/decorators/permissions.decorator';
import { StructureExportService } from './structure-export.service';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';

/**
 * CSV structure import. The browser parses the file and shows an editable
 * table; these endpoints validate it (preview) and write it (commit).
 * Per-level create permissions are checked row by row in the service.
 */
@Controller('imports')
export class ImportsController {
  constructor(
    private readonly importsService: ImportsService,
    private readonly structureExport: StructureExportService,
  ) {}

  /** Super admin: an organization or one building as a Bulk Import (hierarchy) file. */
  @Get('export')
  @SuperAdminOnly()
  export(@Query('organizationId') organizationId?: string, @Query('buildingId') buildingId?: string) {
    return this.structureExport.export(organizationId || undefined, buildingId || undefined);
  }

  @Get('columns')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.BULK_IMPORT_EXECUTE, PermissionsList.SMART_IMPORT_EXECUTE)
  columns() {
    return this.importsService.columns();
  }

  @Post('preview')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.BULK_IMPORT_EXECUTE, PermissionsList.SMART_IMPORT_EXECUTE)
  preview(
    @Body() dto: ImportRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.importsService.preview(dto, user);
  }

  @Post('commit')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.BULK_IMPORT_EXECUTE, PermissionsList.SMART_IMPORT_EXECUTE)
  commit(
    @Body() dto: ImportRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.importsService.commit(dto, user);
  }
}
