import { Body, Controller, Get, Post } from '@nestjs/common';

import { ImportsService } from './imports.service';
import { ImportRequestDto } from './dto/import-request.dto';
import { Permissions } from '../auth/decorators/permissions.decorator';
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
  constructor(private readonly importsService: ImportsService) {}

  @Get('columns')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  columns() {
    return this.importsService.columns();
  }

  @Post('preview')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  preview(
    @Body() dto: ImportRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.importsService.preview(dto, user);
  }

  @Post('commit')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  commit(
    @Body() dto: ImportRequestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.importsService.commit(dto, user);
  }
}
