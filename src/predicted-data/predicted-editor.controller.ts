import { Body, Controller, Get, Post, Put, Query } from '@nestjs/common';

import { Permissions } from '../auth/decorators/permissions.decorator';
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
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  series(
    @Query('buildingId') buildingId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.series(user, buildingId);
  }

  @Get('values')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  values(
    @Query() query: SeriesValuesQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.values(user, query);
  }

  @Put('values')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  updateValues(
    @Body() dto: UpdateValuesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateValues(user, dto);
  }

  @Post('series/move')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  move(@Body() dto: MoveSeriesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.move(user, dto);
  }

  @Post('series/adjust')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  adjust(@Body() dto: AdjustSeriesDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.adjust(user, dto);
  }

  @Post('series/delete')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  deleteSeries(
    @Body() dto: DeleteSeriesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.deleteSeries(user, dto);
  }

  @Post('end-uses/rename')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  renameEndUse(
    @Body() dto: RenameEndUseDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.renameEndUse(user, dto);
  }
}
