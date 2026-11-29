import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { AiService } from './ai.service';
import { ChatDto, DiagnoseDto } from './dto/ai.dto';

/**
 * AI runs only when a user asks (no scheduled jobs), to keep model cost and
 * load predictable. Requires both data read and the ai.chat permission.
 */
@Controller('ai')
export class AiController {
  constructor(private readonly ai: AiService) {}

  /** GET /ai/status — whether a private model server is configured. */
  @Get('status')
  @Permissions(PermissionsList.AI_CHAT)
  status() {
    return this.ai.status();
  }

  /** POST /ai/diagnose — rule-based findings (+ model explanation when available). */
  @Post('diagnose')
  @HttpCode(200)
  @Permissions(PermissionsList.DATA_READ, PermissionsList.AI_CHAT)
  diagnose(@Body() dto: DiagnoseDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ai.diagnose(user, dto);
  }

  /** POST /ai/chat — question about the selected building, answered from its data. */
  @Post('chat')
  @HttpCode(200)
  @Permissions(PermissionsList.DATA_READ, PermissionsList.AI_CHAT)
  chat(@Body() dto: ChatDto, @CurrentUser() user: AuthenticatedUser) {
    return this.ai.chat(user, dto);
  }
}
