import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { CustomThemesController } from './custom-themes.controller';
import { CustomThemesService } from './custom-themes.service';

@Module({
  imports: [PrismaModule],
  controllers: [CustomThemesController],
  providers: [CustomThemesService],
})
export class CustomThemesModule {}
