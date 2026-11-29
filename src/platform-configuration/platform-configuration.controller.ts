import {
  Body,
  Controller,
  Get,
  Param,
  Put,
} from '@nestjs/common';

import { PlatformConfigurationService } from './platform-configuration.service';

import { UpdatePlatformConfigurationDto } from './dto/update-platform-configuration.dto';

import { SuperAdminOnly } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';

@Controller('platform-configuration')
export class PlatformConfigurationController {
  constructor(
    private readonly platformConfigurationService: PlatformConfigurationService,
  ) {}

  @Get(':deploymentId')
  @SuperAdminOnly()
  findByDeployment(
    @Param('deploymentId') deploymentId: string,
  ) {
    return this.platformConfigurationService.findByDeployment(
      deploymentId,
    );
  }

  @Put(':deploymentId')
  @SuperAdminOnly()
  update(
    @Param('deploymentId') deploymentId: string,
    @Body() dto: UpdatePlatformConfigurationDto,
  ) {
    return this.platformConfigurationService.update(
      deploymentId,
      dto,
    );
  }
}