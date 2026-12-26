import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';

import { SuperAdminOnly } from '../auth/decorators/permissions.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { SaveCustomThemeDto } from './custom-themes.dto';
import { CustomThemesService } from './custom-themes.service';

/**
 * Full colour themes made on the Custom theme page. Reading is open to every
 * signed-in user (their organization may use a theme); changes are super admin only.
 */
@Controller('custom-themes')
export class CustomThemesController {
  constructor(private readonly service: CustomThemesService) {}

  @Get()
  list() {
    return this.service.list();
  }

  @Get('usage')
  @SuperAdminOnly()
  usage() {
    return this.service.usage();
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Post()
  @SuperAdminOnly()
  create(@Body() dto: SaveCustomThemeDto, @CurrentUser() user: AuthenticatedUser) {
    return this.service.create(dto, user.id);
  }

  @Patch(':id')
  @SuperAdminOnly()
  update(@Param('id') id: string, @Body() dto: SaveCustomThemeDto) {
    return this.service.update(id, dto);
  }

  @Delete(':id')
  @SuperAdminOnly()
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }
}
