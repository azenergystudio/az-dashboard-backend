import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Put,
} from '@nestjs/common';
import { LightingInstallationsService } from './lighting-installations.service';
import { CreateLightingInstallationDto } from './dto/create-lighting-installation.dto';
import { UpdateLightingInstallationDto } from './dto/update-lighting-installation.dto';
import { LightingInstallationQueryDto } from './dto/lighting-installation-query.dto';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from 'src/auth/decorators/current-user.decorator';
import { AuthenticatedUser } from 'src/auth/interfaces/authenticated-user.interface';

@Controller('lighting-installations')
export class LightingInstallationsController {
  constructor(
    private readonly lightingInstallationsService: LightingInstallationsService,
  ) {}

  @Post()
  @Permissions(PermissionsList.LIGHTING_INSTALLATIONS_CREATE)
  create(
    @Body() dto: CreateLightingInstallationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lightingInstallationsService.create(dto, user);
  }

  @Get()
  @Permissions(PermissionsList.LIGHTING_INSTALLATIONS_READ)
  findAll(
    @Query() query: LightingInstallationQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lightingInstallationsService.findAll(query, user);
  }

  @Get(':id')
  @Permissions(PermissionsList.LIGHTING_INSTALLATIONS_READ)
  findOne(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.lightingInstallationsService.findOne(id, user);
  }

  @Patch(':id')
  @Permissions(PermissionsList.LIGHTING_INSTALLATIONS_UPDATE)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateLightingInstallationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lightingInstallationsService.update(id, dto, user);
  }

  /** Other rooms this lighting serves. */
  @Get(':id/rooms')
  @Permissions(PermissionsList.LIGHTING_INSTALLATIONS_READ)
  getRooms(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.lightingInstallationsService.getRooms(id, user);
  }

  @Put(':id/rooms')
  @Permissions(PermissionsList.LIGHTING_INSTALLATIONS_UPDATE)
  setRooms(
    @Param('id') id: string,
    @Body() body: { roomIds?: string[] },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lightingInstallationsService.setRooms(id, Array.isArray(body?.roomIds) ? body.roomIds : [], user);
  }

  @Delete(':id')
  @Permissions(PermissionsList.LIGHTING_INSTALLATIONS_DELETE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.lightingInstallationsService.remove(id, user);
  }
}
