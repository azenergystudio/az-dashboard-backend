import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { UtilityDataController } from './utility-data.controller';
import { UtilityDataService } from './utility-data.service';

@Module({
  imports: [PrismaModule],
  controllers: [UtilityDataController],
  providers: [UtilityDataService],
})
export class UtilityDataModule {}
