import { Body, Controller, Delete, Get, Post, Query } from '@nestjs/common';

import { Permissions, AnyPermission } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PredictedDataService } from './predicted-data.service';
import {
  PredictedDeleteDto,
  PredictedUploadDto,
} from './dto/predicted-upload.dto';

/**
 * Predicted (Digital Delivery) time-series data for a building:
 * device/equipment readings, baseline/proposed energy end uses, weather.
 */
@Controller('predicted-data')
export class PredictedDataController {
  constructor(private readonly service: PredictedDataService) {}

  @Get('status')
  @Permissions(PermissionsList.DATA_READ)
  status(
    @Query('buildingId') buildingId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.status(user, buildingId);
  }

  @Post('preview')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  preview(
    @Body() dto: PredictedUploadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.preview(user, dto);
  }

  @Post('upload')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  upload(
    @Body() dto: PredictedUploadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.upload(user, dto);
  }

  /** DELETE /predicted-data?buildingId=…&kind=ASSET|ENERGY|WEATHER[&scenarioType=BASELINE|PROPOSED] */
  @Delete()
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_CREATE, PermissionsList.SMART_IMPORT_EXECUTE)
  remove(
    @Query() dto: PredictedDeleteDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.remove(user, dto);
  }
}
