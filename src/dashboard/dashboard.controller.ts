import { Controller, Get, Query } from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { DashboardService } from './dashboard.service';
import { DashboardOverviewService } from './dashboard-overview.service';

@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly overviewService: DashboardOverviewService,
  ) {}

  /**
   * Live + predicted data dashboard for one building and an optional date range.
   * GET /dashboard?buildingId=<id>&from=2026-11-28T00:00:00.000Z&to=2026-11-29T00:00:00.000Z
   */
  @Get()
  @Permissions(PermissionsList.DATA_READ)
  getDashboard(
    @Query('buildingId') buildingId: string,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.dashboardService.getDashboard(
      { buildingId, from, to },
      user as any,
    );
  }

  /** Whole-building overview: asset counts, energy, weather, alerts, data status. */
  @Get('overview')
  @Permissions(PermissionsList.BUILDINGS_READ)
  overview(
    @Query('buildingId') buildingId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('span') span?: string,
    @Query('year') year?: string,
    @Query('month') month?: string,
  ) {
    return this.overviewService.overview(user, buildingId, span, year, month);
  }
}
