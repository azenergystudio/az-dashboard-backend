import { Controller, Get, Query } from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { EnergyService } from './energy.service';
import { AlertsService } from './alerts.service';
import { ReportsService } from './reports.service';

@Controller()
export class AnalyticsController {
  constructor(
    private readonly energy: EnergyService,
    private readonly alerts: AlertsService,
    private readonly reports: ReportsService,
  ) {}

  /**
   * GET /reports/data?buildingId&from=YYYY-MM-DD&to=YYYY-MM-DD&category=all|energy|weather|device|equipment|floor|room&itemId&kind=LIVE|PREDICTED
   * Ready-made report tables for the Reports page (CSV / PDF downloads).
   */
  /** GET /reports/availability?buildingId – which kinds of data a building has (lighting, sensors, water …). */
  @Get('reports/availability')
  @Permissions(PermissionsList.DATA_READ)
  reportAvailability(@Query('buildingId') buildingId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.reports.availability(user, buildingId);
  }

  @Get('reports/data')
  @Permissions(PermissionsList.DATA_READ)
  reportData(@Query() query: Record<string, string>, @CurrentUser() user: AuthenticatedUser) {
    return this.reports.data(user, query);
  }

  /**
   * GET /energy/summary?buildingId=…&period=today|daily|weekly|monthly|yearly|cumulative
   * Baseline vs proposed (predicted) energy, end-use breakdown, series and weather.
   */
  /**
   * GET /energy/compare?buildingId&view=day|range|month|year&date=MM-DD&from=MM-DD&to=MM-DD&month=1-12&years=2026,2025&endUseId
   * Same calendar window across several years (one series per year).
   */
  @Get('energy/compare')
  @Permissions(PermissionsList.DATA_READ)
  energyCompare(
    @Query('buildingId') buildingId: string,
    @Query() query: Record<string, string>,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.energy.compare(user, buildingId, query);
  }

  /** GET /weather/series?buildingId&from&to&bucket=hour|day|week|month|year */
  @Get('weather/series')
  @Permissions(PermissionsList.DATA_READ)
  weatherSeries(
    @Query('buildingId') buildingId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('bucket') bucket?: string,
  ) {
    return this.energy.weatherSeries(user, buildingId, from, to, bucket);
  }

  @Get('energy/summary')
  @Permissions(PermissionsList.DATA_READ)
  energySummary(
    @Query('buildingId') buildingId: string,
    @Query('period') period: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('bucket') bucket?: string,
  ) {
    return this.energy.summary(user, buildingId, period, from, to, bucket);
  }

  /** GET /alerts?buildingId=…&warning=20&critical=40 */
  @Get('alerts')
  @Permissions(PermissionsList.DATA_READ)
  listAlerts(
    @Query('buildingId') buildingId: string,
    @Query('warning') warning: string | undefined,
    @Query('critical') critical: string | undefined,
    @Query('limit') limit: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.alerts.list(user, buildingId, {
      warning: warning ? Number(warning) : undefined,
      critical: critical ? Number(critical) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }
}
