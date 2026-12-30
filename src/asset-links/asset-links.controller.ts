import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { AssetLinksService } from './asset-links.service';
import {
  CreateEquipmentDeviceDto,
  CreateEquipmentRoomDto,
  MappingQueryDto,
  SetAssetParametersDto,
  SetDevicesDto,
  SetRoomsDto,
} from './dto/asset-links.dto';

/** Rooms, attached devices and parameters of devices / equipment. */
@Controller()
export class AssetLinksController {
  constructor(private readonly service: AssetLinksService) {}

  // Devices
  @Get('devices/:id/rooms')
  @Permissions(PermissionsList.DEVICES_READ)
  deviceRooms(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.getRooms(user, 'device', id);
  }

  @Put('devices/:id/rooms')
  @Permissions(PermissionsList.DEVICES_UPDATE)
  setDeviceRooms(
    @Param('id') id: string,
    @Body() dto: SetRoomsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.setRooms(user, 'device', id, dto.roomIds);
  }

  @Get('devices/:id/parameters')
  @Permissions(PermissionsList.DEVICES_READ)
  deviceParameters(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.getParameters(user, 'device', id);
  }

  @Put('devices/:id/parameters')
  @Permissions(PermissionsList.DEVICES_UPDATE)
  setDeviceParameters(
    @Param('id') id: string,
    @Body() dto: SetAssetParametersDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.setParameters(user, 'device', id, dto);
  }

  // Equipment
  @Get('equipments/:id/rooms')
  @Permissions(PermissionsList.EQUIPMENTS_READ)
  equipmentRooms(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.getRooms(user, 'equipment', id);
  }

  @Put('equipments/:id/rooms')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  setEquipmentRooms(
    @Param('id') id: string,
    @Body() dto: SetRoomsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.setRooms(user, 'equipment', id, dto.roomIds);
  }

  @Get('equipments/:id/devices')
  @Permissions(PermissionsList.EQUIPMENTS_READ)
  equipmentDevices(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.getEquipmentDevices(user, id);
  }

  @Put('equipments/:id/devices')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  setEquipmentDevices(
    @Param('id') id: string,
    @Body() dto: SetDevicesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.setEquipmentDevices(user, id, dto.deviceIds);
  }

  @Get('equipments/:id/parameters')
  @Permissions(PermissionsList.EQUIPMENTS_READ)
  equipmentParameters(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.getParameters(user, 'equipment', id);
  }

  @Put('equipments/:id/parameters')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  setEquipmentParameters(
    @Param('id') id: string,
    @Body() dto: SetAssetParametersDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.setParameters(user, 'equipment', id, dto);
  }

  // Building-wide parameter map + end-use catalog
  @Get('asset-parameters')
  @Permissions(PermissionsList.DEVICES_READ)
  buildingParameters(
    @Query('buildingId') buildingId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.buildingParameters(user, buildingId);
  }

  @Get('energy/end-uses')
  @Permissions(PermissionsList.DATA_READ)
  endUses() {
    return this.service.endUses();
  }

  // Single-row mapping APIs
  @Get('equipment-device-mappings')
  @Permissions(PermissionsList.EQUIPMENTS_READ)
  listEquipmentDevices(
    @Query() query: MappingQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.listEquipmentDevices(user, query);
  }

  @Post('equipment-device-mappings')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  addEquipmentDevice(
    @Body() dto: CreateEquipmentDeviceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.addEquipmentDevice(user, dto.equipmentId, dto.deviceId);
  }

  @Delete('equipment-device-mappings/:id')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  removeEquipmentDevice(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.removeEquipmentDevice(user, id);
  }

  @Get('equipment-room-mappings')
  @Permissions(PermissionsList.EQUIPMENTS_READ)
  listEquipmentRooms(
    @Query() query: MappingQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.listEquipmentRooms(user, query);
  }

  @Post('equipment-room-mappings')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  addEquipmentRoom(
    @Body() dto: CreateEquipmentRoomDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.addEquipmentRoom(user, dto.equipmentId, dto.roomId);
  }

  @Delete('equipment-room-mappings/:id')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  removeEquipmentRoom(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.removeEquipmentRoom(user, id);
  }

  // Attachments between any two assets (device, equipment, sensor, lighting).
  @Get('asset-attachments')
  @Permissions(PermissionsList.BUILDINGS_READ)
  attachments(@Query('kind') kind: string, @Query('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.listAttachments(user, kind, id);
  }

  @Post('asset-attachments')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  attach(
    @Body() body: { aKind: string; aId: string; bKind: string; bId: string },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.addAttachment(user, { kind: String(body?.aKind ?? ''), id: String(body?.aId ?? '') }, { kind: String(body?.bKind ?? ''), id: String(body?.bId ?? '') });
  }

  @Delete('asset-attachments/:id')
  @Permissions(PermissionsList.EQUIPMENTS_UPDATE)
  detach(@Param('id') id: string, @Query('via') via: string | undefined, @CurrentUser() user: AuthenticatedUser) {
    return this.service.removeAttachment(user, id, via);
  }
}
