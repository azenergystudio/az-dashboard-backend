import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { DeploymentService } from './deployment.service';

import { CreateDeploymentDto } from './dto/create-deployment.dto';
import { UpdateDeploymentDto } from './dto/update-deployment.dto';
import { DeploymentQueryDto } from './dto/deployment-query.dto';

import { SuperAdminOnly } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';

@Controller('deployments')
export class DeploymentController {
  constructor(
    private readonly deploymentService: DeploymentService,
  ) {}

  @Post()
  @SuperAdminOnly()
  create(
    @Body() dto: CreateDeploymentDto,
  ) {
    return this.deploymentService.create(dto);
  }

  @Get()
  @SuperAdminOnly()
  findAll(
    @Query() query: DeploymentQueryDto,
  ) {
    return this.deploymentService.findAll(query);
  }

  @Get(':id')
  @SuperAdminOnly()
  findOne(
    @Param('id') id: string,
  ) {
    return this.deploymentService.findOne(id);
  }

  @Patch(':id')
  @SuperAdminOnly()
  update(
    @Param('id') id: string,
    @Body() dto: UpdateDeploymentDto,
  ) {
    return this.deploymentService.update(
      id,
      dto,
    );
  }

  @Delete(':id')
  @SuperAdminOnly()
  remove(
    @Param('id') id: string,
  ) {
    return this.deploymentService.remove(id);
  }
}