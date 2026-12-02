import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';

import { Public } from '../auth/decorators/public.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import {
  CreateIngestionKeyDto,
  IngestionKeyQueryDto,
  LiveIngestDto,
} from './dto/ingestion.dto';
import { IngestKeyGuard } from './ingest-key.guard';
import { IngestionService } from './ingestion.service';

@Controller()
export class IngestionController {
  constructor(private readonly service: IngestionService) {}

  /** Live data from gateways (BMS / IoT / Digital Twin) → LiveData table. Auth: X-Api-Key. */
  @Post(['ingest/live-data', 'ingest/telemetry'])
  @Public()
  @UseGuards(IngestKeyGuard)
  @HttpCode(200)
  ingest(@Body() dto: LiveIngestDto, @Req() request: any) {
    return this.service.ingest(request.ingestionKey, dto, request.ip);
  }

  @Get('ingestion-keys')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  list(
    @Query() query: IngestionKeyQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.listKeys(user, query.organizationId);
  }

  @Post('ingestion-keys')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  create(
    @Body() dto: CreateIngestionKeyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.createKey(user, dto);
  }

  @Delete('ingestion-keys/:id')
  @Permissions(PermissionsList.IMPORTS_EXECUTE)
  revoke(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.revokeKey(user, id);
  }
}
