import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { ReadingsModule } from '../readings/readings.module';
import { PredictedDataController } from './predicted-data.controller';
import { PredictedDataService } from './predicted-data.service';

@Module({
  imports: [PrismaModule, AuthorizationModule, ReadingsModule],
  controllers: [PredictedDataController],
  providers: [PredictedDataService],
})
export class PredictedDataModule {}
