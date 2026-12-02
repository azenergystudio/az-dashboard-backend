import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
} from '@nestjs/common';

import { DeviceRoomMappingsService } from './device-room-mappings.service';
import { CreateDeviceRoomMappingDto } from './dto/create-device-room-mapping.dto';
import { DeviceRoomMappingQueryDto } from './dto/device-room-mapping-query.dto';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

@Controller('device-room-mappings')
export class DeviceRoomMappingsController {
  constructor(private readonly service: DeviceRoomMappingsService) {}

  @Post()
  @Permissions(PermissionsList.DEVICES_UPDATE)
  create(
    @Body() dto: CreateDeviceRoomMappingDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.create(dto, user);
  }

  @Get()
  @Permissions(PermissionsList.DEVICES_READ)
  findAll(
    @Query() query: DeviceRoomMappingQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.findAll(query, user);
  }

  @Get(':id')
  @Permissions(PermissionsList.DEVICES_READ)
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.findOne(id, user);
  }

  @Delete(':id')
  @Permissions(PermissionsList.DEVICES_UPDATE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.remove(id, user);
  }
}
