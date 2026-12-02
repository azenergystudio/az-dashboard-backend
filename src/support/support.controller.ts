import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { SuperAdminOnly } from '../auth/decorators/permissions.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { SupportAccessService } from './support-access.service';
import { SupportService } from './support.service';
import { ActivityQueryDto, SetSupportAccessDto } from './support.dto';

@Controller('support')
export class SupportController {
  constructor(
    private readonly support: SupportService,
    private readonly access: SupportAccessService,
  ) {}

  /** Organization admin: support access of my organization. */
  @Get('access/me')
  myAccess(@CurrentUser() user: AuthenticatedUser) {
    return this.access.myStatus(user);
  }

  /** Organization admin with support control: switch support access on / off. */
  @Put('access/me')
  setMyAccess(
    @Body() dto: SetSupportAccessDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.access.setAccess(user, dto.enabled, dto.hours ?? null);
  }

  /** Super admin: support access of every organization. */
  @Get('access')
  @SuperAdminOnly()
  overview() {
    return this.access.overview();
  }

  @Get('activity')
  @SuperAdminOnly()
  activity(@Query() query: ActivityQueryDto) {
    return this.support.activity(query);
  }

  @Get('activity/:id')
  @SuperAdminOnly()
  activityItem(@Param('id') id: string) {
    return this.support.activityItem(id);
  }

  @Get('health')
  @SuperAdminOnly()
  health() {
    return this.support.health();
  }
}
