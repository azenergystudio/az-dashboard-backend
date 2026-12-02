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

import { EquipmentsService } from './equipments.service';
import { CreateEquipmentDto } from './dto/create-equipments.dto';
import { EquipmentQueryDto } from './dto/equipments-query.dto';
import { UpdateEquipmentDto } from './dto/update-equipments.dto';
import { Permissions } from 'src/auth/decorators/permissions.decorator';
import { PermissionsList } from 'src/auth/constants/permissions';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

@Controller('equipments')
export class EquipmentsController {
  constructor(private readonly equipmentsService: EquipmentsService) {}

  @Post()
  @Permissions(PermissionsList.EQUIPMENTS_CREATE)
  create(
    @Body() dto: CreateEquipmentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.equipmentsService.create(dto, user);
  }

  @Get()
  @Permissions(PermissionsList.EQUIPMENTS_READ)
  findAll(
    @Query() query: EquipmentQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.equipmentsService.findAll(query, user);
  }

  @Get(':id')
  @Permissions(PermissionsList.EQUIPMENTS_READ)
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.equipmentsService.findOne(id, user);
  }

  @Patch(':id')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateEquipmentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.equipmentsService.update(id, dto, user);
  }

  @Delete(':id')
  @Permissions(PermissionsList.EQUIPMENTS_DELETE)
  remove(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('permanent') permanent?: string,
  ) {
    return this.equipmentsService.remove(id, user, permanent === 'true');
  }
}
