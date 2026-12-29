import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { SchematicsController } from './schematics.controller';
import { SchematicsService } from './schematics.service';

@Module({
  imports: [PrismaModule],
  controllers: [SchematicsController],
  providers: [SchematicsService],
})
export class SchematicsModule {}
