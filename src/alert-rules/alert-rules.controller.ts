import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { Permissions, AnyPermission } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { TenancyService } from '../tenancy/tenancy.service';
import { AlertRulesService } from './alert-rules.service';
import { AlertEngineService } from './alert-engine.service';

@Controller()
export class AlertRulesController {
  constructor(
    private readonly rules: AlertRulesService,
    private readonly engine: AlertEngineService,
    private readonly tenancy: TenancyService,
  ) {}

  @Get('alert-rules/status')
  @Permissions(PermissionsList.DATA_READ)
  status() {
    return this.engine.status;
  }

  @Get('alert-rules')
  @Permissions(PermissionsList.DATA_READ)
  list(@Query('buildingId') buildingId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.rules.list(user, buildingId);
  }

  /** Body: { buildingId, rows: [{ "Alert name": …, … }], replace?: boolean, dryRun?: boolean } */
  @Post('alert-rules/import')
  @AnyPermission(PermissionsList.ALERT_RULES_CREATE, PermissionsList.ALERT_RULES_UPDATE)
  import(@Body() body: { buildingId: string; rows: Record<string, unknown>[]; replace?: boolean; dryRun?: boolean }, @CurrentUser() user: AuthenticatedUser) {
    return this.rules.import(user, body.buildingId, body.rows, Boolean(body.replace), Boolean(body.dryRun));
  }

  @Patch('alert-rules/:id')
  @Permissions(PermissionsList.ALERT_RULES_UPDATE)
  update(@Param('id') id: string, @Body() body: Record<string, unknown>, @CurrentUser() user: AuthenticatedUser) {
    return this.rules.update(user, id, body);
  }

  @Delete('alert-rules/:id')
  @Permissions(PermissionsList.ALERT_RULES_DELETE)
  remove(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.rules.remove(user, id);
  }

  /** Check the building's rules now (instead of waiting for the next run). */
  @Post('alert-rules/check')
  @Permissions(PermissionsList.DATA_READ)
  async check(@Body() body: { buildingId: string }, @CurrentUser() user: AuthenticatedUser) {
    await this.tenancy.assertBuilding(user, body.buildingId);
    return this.engine.runBuilding(body.buildingId);
  }

  @Post('alert-rules/test-email')
  @Permissions(PermissionsList.DATA_READ)
  testEmail(@CurrentUser() user: AuthenticatedUser) {
    return this.engine.testEmail(user.email);
  }

  @Get('alert-events')
  @Permissions(PermissionsList.DATA_READ)
  events(
    @Query('buildingId') buildingId: string,
    @Query('status') status: string,
    @Query('limit') limit: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.rules.events(user, buildingId, status ?? 'open', Number(limit) || 200, from, to);
  }

  /** Readings around one alert (live, Baseline model) with the rule's limits, for its chart. */
  @Get('alert-events/:id/series')
  @Permissions(PermissionsList.DATA_READ)
  series(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.rules.eventSeries(user, id);
  }

  @Get('alert-events/count')
  @Permissions(PermissionsList.DATA_READ)
  count(@Query('buildingId') buildingId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.rules.counts(user, buildingId);
  }

  @Post('alert-events/:id/acknowledge')
  @Permissions(PermissionsList.DATA_READ)
  acknowledge(@Param('id') id: string, @Body() body: { note?: string }, @CurrentUser() user: AuthenticatedUser) {
    return this.rules.acknowledge(user, id, body?.note);
  }

  @Post('alert-events/:id/close')
  @Permissions(PermissionsList.DATA_READ)
  close(@Param('id') id: string, @Body() body: { note?: string }, @CurrentUser() user: AuthenticatedUser) {
    return this.rules.close(user, id, body?.note);
  }

  @Post('alert-events/:id/comment')
  @Permissions(PermissionsList.DATA_READ)
  comment(@Param('id') id: string, @Body() body: { note: string }, @CurrentUser() user: AuthenticatedUser) {
    return this.rules.comment(user, id, body?.note);
  }
}
