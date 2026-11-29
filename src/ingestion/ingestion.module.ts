import { Module } from '@nestjs/common';

import { ReadingsModule } from '../readings/readings.module';
import { IngestionController } from './ingestion.controller';
import { IngestKeyGuard } from './ingest-key.guard';
import { IngestionService } from './ingestion.service';

@Module({
  imports: [ReadingsModule],
  controllers: [IngestionController],
  providers: [IngestionService, IngestKeyGuard],
})
export class IngestionModule {}
