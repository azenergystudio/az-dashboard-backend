import { Body, Controller, Delete, Get, Post, Query } from '@nestjs/common';

import { Permissions } from '../auth/decorators/permissions.decorator';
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
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  preview(
    @Body() dto: PredictedUploadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.preview(user, dto);
  }

  @Post('upload')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  upload(
    @Body() dto: PredictedUploadDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.upload(user, dto);
  }

  /** DELETE /predicted-data?buildingId=…&kind=ASSET|ENERGY|WEATHER[&scenarioType=BASELINE|PROPOSED] */
  @Delete()
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  remove(
    @Query() dto: PredictedDeleteDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.remove(user, dto);
  }
}
