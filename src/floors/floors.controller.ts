import type { Response } from 'express';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile, Res } from '@nestjs/common';

import { FloorsService } from './floors.service';
import { CreateFloorDto } from './dto/create-floor.dto';
import { UpdateFloorDto } from './dto/update-floor.dto';
import { FloorQueryDto } from './dto/floor-query.dto';
import { UploadFloorPlanDto } from './dto/upload-floor-plan.dto';
import { SaveRoomLayoutDto } from './dto/save-room-layout.dto';
import { Permissions, AnyPermission } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from 'src/auth/constants/permissions';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

@Controller('floors')
export class FloorsController {
  constructor(private readonly floorsService: FloorsService) {}

  @Post()
  @Permissions(PermissionsList.FLOORS_CREATE)
  create(@Body() dto: CreateFloorDto, @CurrentUser() user: AuthenticatedUser) {
    return this.floorsService.create(dto, user);
  }

  @Get()
  @Permissions(PermissionsList.FLOORS_READ)
  findAll(
    @Query() query: FloorQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.floorsService.findAll(query, user);
  }

  @Get(':id')
  @Permissions(PermissionsList.FLOORS_READ)
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.floorsService.findOne(id, user);
  }

  /** Everything the floor-plan page needs in one call: rooms, devices, equipment, mappings. */
  @Get(':id/layout')
  @Permissions(PermissionsList.FLOORS_READ, PermissionsList.ROOMS_READ)
  layout(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.floorsService.layout(id, user);
  }

  @Get(':id/plan/image')
  @Permissions(PermissionsList.FLOORS_READ)
  async planImage(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { stream, mime } = await this.floorsService.planImage(id, user);
    // Never run anything inside an image (e.g. an SVG opened directly).
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(stream, { type: mime, disposition: 'inline' });
  }

  @Post(':id/plan')
  @AnyPermission(PermissionsList.FLOORS_UPDATE, PermissionsList.FLOOR_PLANS_UPDATE)
  uploadPlan(
    @Param('id') id: string,
    @Body() dto: UploadFloorPlanDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.floorsService.uploadPlan(id, dto, user);
  }

  /**
   * Saves approved room boundaries (detected or drawn) to the Room table:
   * updates existing rooms and creates new ones on this floor.
   */
  @Post(':id/rooms/layout')
  @AnyPermission(PermissionsList.ROOMS_UPDATE, PermissionsList.FLOOR_PLANS_UPDATE)
  saveLayout(
    @Param('id') id: string,
    @Body() dto: SaveRoomLayoutDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.floorsService.saveRoomLayout(id, dto, user);
  }

  @Delete(':id/plan')
  @AnyPermission(PermissionsList.FLOORS_UPDATE, PermissionsList.FLOOR_PLANS_UPDATE)
  removePlan(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.floorsService.removePlan(id, user);
  }

  @Patch(':id')
  @Permissions(PermissionsList.FLOORS_UPDATE)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateFloorDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.floorsService.update(id, dto, user);
  }

  @Delete(':id')
  @Permissions(PermissionsList.FLOORS_DELETE)
  remove(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('permanent') permanent?: string,
  ) {
    return this.floorsService.remove(id, user, permanent === 'true');
  }
}
