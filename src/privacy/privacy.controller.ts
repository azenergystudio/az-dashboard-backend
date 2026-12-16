import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { CURRENT_TERMS_VERSION, PrivacyService } from './privacy.service';

/**
 * GET   /privacy/terms                 current Terms / Privacy version
 * POST  /privacy/accept-terms          { version }  – consent record for the signed-in user
 * GET   /privacy/export                download my personal data (JSON)
 * GET   /privacy/requests/mine         my requests
 * POST  /privacy/requests              { type: EXPORT|CORRECTION|DELETION|OTHER, message }
 * GET   /privacy/requests              admins: requests to handle
 * PATCH /privacy/requests/:id          admins: { status, response, erase }
 */
@Controller('privacy')
export class PrivacyController {
  constructor(private readonly privacy: PrivacyService) {}

  @Get('terms')
  terms() {
    return { version: CURRENT_TERMS_VERSION };
  }

  @Post('accept-terms')
  accept(@CurrentUser() user: AuthenticatedUser, @Body() body: { version?: string }) {
    return this.privacy.acceptTerms(user, String(body?.version ?? ''));
  }

  @Get('export')
  export(@CurrentUser() user: AuthenticatedUser) {
    return this.privacy.exportMine(user);
  }

  @Get('requests/mine')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.privacy.listMine(user);
  }

  @Post('requests')
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: { type?: string; message?: string }) {
    return this.privacy.createRequest(user, body ?? {});
  }

  @Get('requests')
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.privacy.listToHandle(user);
  }

  @Patch('requests/:id')
  resolve(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() body: { status?: string; response?: string; erase?: boolean }) {
    return this.privacy.resolve(user, id, body ?? {});
  }
}
