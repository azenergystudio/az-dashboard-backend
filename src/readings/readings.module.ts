import { Module } from '@nestjs/common';

import { LatestValuesService } from './latest-values.service';
import { ReadingsController } from './readings.controller';
import { ReadingsService } from './readings.service';

@Module({
  controllers: [ReadingsController],
  providers: [ReadingsService, LatestValuesService],
  exports: [ReadingsService, LatestValuesService],
})
export class ReadingsModule {}
