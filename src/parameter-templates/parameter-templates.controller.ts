import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { ParameterTemplatesService } from './parameter-templates.service';

import { CreateParameterTemplateDto } from './dto/create-parameter-template.dto';
import { UpdateParameterTemplateDto } from './dto/update-parameter-template.dto';
import { ParameterTemplateQueryDto } from './dto/parameter-template-query.dto';
import { ReplaceTemplateParametersDto } from './dto/parameter-template-items.dto';

import { Permissions } from '../auth/decorators/permissions.decorator';
import { PermissionsList } from '../auth/constants/permissions';

@Controller('parameter-templates')
export class ParameterTemplatesController {
  constructor(
    private readonly parameterTemplatesService: ParameterTemplatesService,
  ) {}

  @Post()
  @Permissions(PermissionsList.PARAMETER_TEMPLATES_CREATE)
  create(@Body() dto: CreateParameterTemplateDto) {
    return this.parameterTemplatesService.create(dto);
  }

  @Get()
  @Permissions(PermissionsList.PARAMETER_TEMPLATES_READ)
  findAll(@Query() query: ParameterTemplateQueryDto) {
    return this.parameterTemplatesService.findAll(query);
  }

  @Get(':id')
  @Permissions(PermissionsList.PARAMETER_TEMPLATES_READ)
  findOne(@Param('id') id: string) {
    return this.parameterTemplatesService.findOne(id);
  }

  @Patch(':id')
  @Permissions(PermissionsList.PARAMETER_TEMPLATES_UPDATE)
  update(
    @Param('id') id: string,
    @Body() dto: UpdateParameterTemplateDto,
  ) {
    return this.parameterTemplatesService.update(id, dto);
  }

  @Put(':id/parameters')
  @Permissions(PermissionsList.PARAMETER_TEMPLATES_UPDATE)
  replaceParameters(
    @Param('id') id: string,
    @Body() dto: ReplaceTemplateParametersDto,
  ) {
    return this.parameterTemplatesService.replaceParameters(
      id,
      dto,
    );
  }

  @Delete(':id')
  @Permissions(PermissionsList.PARAMETER_TEMPLATES_DELETE)
  remove(@Param('id') id: string, @Query('permanent') permanent?: string) {
    return this.parameterTemplatesService.remove(id, permanent === 'true');
  }
}