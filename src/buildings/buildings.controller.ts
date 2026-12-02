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

import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from 'src/auth/constants/permissions';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';
import { BuildingQueryDto } from './dtos/building-query.dto';
import { CreateBuildingDto } from './dtos/create-building.dto';
import { UpdateBuildingDto } from './dtos/update-building.dto';
import { BuildingsService } from './buildings.service';

@Controller('buildings')
export class BuildingsController {
  constructor(private readonly buildingsService: BuildingsService) {}

  @Get()
  @Permissions(PermissionsList.BUILDINGS_READ)
  findAll(
    @Query() query: BuildingQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.buildingsService.findAll(query, user);
  }

  @Get(':id')
  @Permissions(PermissionsList.BUILDINGS_READ)
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.buildingsService.findOne(id, user);
  }

  @Post()
  @Permissions(PermissionsList.BUILDINGS_CREATE)
  create(
    @Body() dto: CreateBuildingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.buildingsService.create(dto, user);
  }

  @Patch(':id')
  @Permissions(PermissionsList.BUILDINGS_UPDATE)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateBuildingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.buildingsService.update(id, dto, user);
  }

  @Delete(':id')
  @Permissions(PermissionsList.BUILDINGS_DELETE)
  remove(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('permanent') permanent?: string,
  ) {
    return this.buildingsService.remove(id, user, permanent === 'true');
  }
}
