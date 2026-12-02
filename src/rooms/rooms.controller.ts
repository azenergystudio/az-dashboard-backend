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

import { RoomsService } from './rooms.service';
import { CreateRoomDto } from './dto/create-room.dto';
import { UpdateRoomDto } from './dto/update-room.dto';
import { RoomQueryDto } from './dto/room-query.dto';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from 'src/auth/constants/permissions';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

// Previously these routes required 'room.view' / 'room.create' etc., which do
// not exist in the permission catalogue — only super admins could use them.
@Controller('rooms')
export class RoomsController {
  constructor(private readonly roomsService: RoomsService) {}

  @Post()
  @Permissions(PermissionsList.ROOMS_CREATE)
  create(@Body() dto: CreateRoomDto, @CurrentUser() user: AuthenticatedUser) {
    return this.roomsService.create(dto, user);
  }

  @Get()
  @Permissions(PermissionsList.ROOMS_READ)
  findAll(
    @Query() query: RoomQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.roomsService.findAll(query, user);
  }

  @Get(':id')
  @Permissions(PermissionsList.ROOMS_READ)
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.roomsService.findOne(id, user);
  }

  @Patch(':id')
  @Permissions(PermissionsList.ROOMS_UPDATE)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateRoomDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.roomsService.update(id, dto, user);
  }

  @Delete(':id')
  @Permissions(PermissionsList.ROOMS_DELETE)
  remove(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('permanent') permanent?: string,
  ) {
    return this.roomsService.remove(id, user, permanent === 'true');
  }
}
