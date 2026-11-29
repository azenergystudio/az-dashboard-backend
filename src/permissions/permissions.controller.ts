import {
  Controller,
  Get,
  Param,
  Query,
} from '@nestjs/common';

import { PermissionsService } from './permissions.service';
import { QueryPermissionsDto } from './dto/query-permissions.dto';

import { SuperAdminOnly } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from 'src/auth/constants/permissions';

@Controller('permissions')
export class PermissionsController {
  constructor(
    private readonly permissionsService: PermissionsService,
  ) {}

  @Get()

  @SuperAdminOnly()
  findAll(
    @Query() query: QueryPermissionsDto,
  ) {
    return this.permissionsService.findAll(query);
  }

  @Get(':id')

  @SuperAdminOnly()
  findOne(@Param('id') id: string) {
    return this.permissionsService.findOne(id);
  }
}