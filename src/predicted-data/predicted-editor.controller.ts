import { Body, Controller, Get, Post, Put, Query } from '@nestjs/common';

import { AnyPermission } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PredictedEditorService } from './predicted-editor.service';
import {
  AdjustSeriesDto,
  DeleteSeriesDto,
  MoveSeriesDto,
  RenameEndUseDto,
  SeriesValuesQueryDto,
  UpdateValuesDto,
} from './dto/predicted-editor.dto';

/** Edit uploaded predicted data (Predicted Data → Edit data). */
@Controller('predicted-data')
export class PredictedEditorController {
  constructor(private readonly service: PredictedEditorService) {}

  @Get('series')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_UPDATE)
  series(
    @Query('buildingId') buildingId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.series(user, buildingId);
  }

  @Get('values')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_UPDATE)
  values(
    @Query() query: SeriesValuesQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.values(user, query);
  }

  @Put('values')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_UPDATE)
  updateValues(
    @Body() dto: UpdateValuesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateValues(user, dto);
  }

  @Post('series/move')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_UPDATE)
  move(@Body() dto: MoveSeriesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.move(user, dto);
  }

  @Post('series/adjust')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_UPDATE)
  adjust(@Body() dto: AdjustSeriesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.adjust(user, dto);
  }

  @Post('series/delete')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_UPDATE)
  deleteSeries(
    @Body() dto: DeleteSeriesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.deleteSeries(user, dto);
  }

  @Post('end-uses/rename')
  @AnyPermission(PermissionsList.IMPORTS_EXECUTE, PermissionsList.CALIBRATED_DATA_UPDATE)
  renameEndUse(
    @Body() dto: RenameEndUseDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.renameEndUse(user, dto);
  }
}
