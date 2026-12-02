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

import { OrganizationsService } from './organizations.service';
import { CreateOrganizationDto } from './dto/create-organization.dto';
import { OrganizationQueryDto } from './dto/organization-query.dto';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { SuperAdminOnly } from '../auth/decorators/permissions.decorator';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Post()
  @SuperAdminOnly()
  create(@Body() dto: CreateOrganizationDto) {
    return this.organizationsService.create(dto);
  }

  /** Super admin: all organizations. Everyone else: only their own. */
  @Get()
  findAll(
    @Query() query: OrganizationQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.organizationsService.findAll(query, user);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.organizationsService.findOne(id, user);
  }

  @Patch(':id')
  @SuperAdminOnly()
  update(@Param('id') id: string, @Body() dto: UpdateOrganizationDto) {
    return this.organizationsService.update(id, dto);
  }

  @Delete(':id')
  @SuperAdminOnly()
  remove(@Param('id') id: string, @Query('permanent') permanent?: string) {
    return this.organizationsService.remove(id, permanent === 'true');
  }

  // ---------------------------------------------------------------- database

  /** Creates the dedicated database (if needed), applies migrations and copies reference data. */
  @Post(':id/database/provision')
  @SuperAdminOnly()
  provision(@Param('id') id: string) {
    return this.organizationsService.provisionDatabase(id);
  }

  /** Copies the organization's current data (buildings → readings) into its dedicated database. */
  @Post(':id/database/sync')
  @SuperAdminOnly()
  sync(@Param('id') id: string) {
    return this.organizationsService.syncDatabase(id);
  }
}
