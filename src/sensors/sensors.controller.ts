import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { SensorsService } from './sensors.service';
import { CreateSensorDto } from './dto/create-sensor.dto';
import { UpdateSensorDto } from './dto/update-sensor.dto';
import { SensorQueryDto } from './dto/sensor-query.dto';
import { Permissions } from 'src/auth/decorators/permissions.decorator';
import { PermissionsList } from 'src/auth/constants/permissions';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

@Controller('sensors')
export class SensorsController {
  constructor(private readonly sensorsService: SensorsService) {}

  @Post()
  @Permissions(PermissionsList.SENSORS_CREATE)
  create(@Body() dto: CreateSensorDto, @CurrentUser() user: AuthenticatedUser) {
    return this.sensorsService.create(dto, user);
  }

  @Get()
  @Permissions(PermissionsList.SENSORS_READ)
  findAll(
    @Query() query: SensorQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.sensorsService.findAll(query, user);
  }

  @Get(':id')
  @Permissions(PermissionsList.SENSORS_READ)
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sensorsService.findOne(id, user);
  }

  @Patch(':id')
  @Permissions(PermissionsList.SENSORS_UPDATE)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateSensorDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.sensorsService.update(id, dto, user);
  }

  /** Other rooms the sensor serves. */
  @Get(':id/rooms')
  @Permissions(PermissionsList.SENSORS_READ)
  getRooms(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sensorsService.getRooms(id, user);
  }

  @Put(':id/rooms')
  @Permissions(PermissionsList.SENSORS_UPDATE)
  setRooms(
    @Param('id') id: string,
    @Body() body: { roomIds?: string[] },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.sensorsService.setRooms(id, Array.isArray(body?.roomIds) ? body.roomIds : [], user);
  }

  @Delete(':id')
  @Permissions(PermissionsList.SENSORS_DELETE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sensorsService.remove(id, user);
  }
}
