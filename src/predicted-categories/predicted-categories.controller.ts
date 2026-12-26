import { Body, Controller, Delete, Get, Param, Patch, Query } from '@nestjs/common';

import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { UpdatePredictedCategoryDto } from './predicted-categories.dto';
import { PredictedCategoriesService } from './predicted-categories.service';

/** Predicted-data categories of a building (Baseline, Reference, ECM1 …). */
@Controller('predicted-categories')
export class PredictedCategoriesController {
  constructor(private readonly service: PredictedCategoriesService) {}

  @Get()
  @Permissions(PermissionsList.DATA_READ)
  list(@Query('buildingId') buildingId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.list(user, buildingId);
  }

  @Get('item-series')
  @Permissions(PermissionsList.DATA_READ)
  itemSeries(
    @Query() q: { buildingId: string; entityId: string; from?: string; to?: string; bucket?: string; parameterIds?: string },
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.itemSeries(user, q);
  }

  @Get('energy')
  @Permissions(PermissionsList.DATA_READ)
  energy(@Query() q: { buildingId: string; from?: string; to?: string; bucket?: string }, @CurrentUser() user: AuthenticatedUser) {
    return this.service.energy(user, q);
  }

  @Patch(':id')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  update(@Param('id') id: string, @Body() dto: UpdatePredictedCategoryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.update(user, id, dto);
  }

  @Delete(':id')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.remove(user, id);
  }
}
