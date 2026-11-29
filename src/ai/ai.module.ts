import { Module } from '@nestjs/common';

import { AnalyticsModule } from '../analytics/analytics.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { DiagnosisService } from './diagnosis.service';
import { LlmClient } from './llm.client';

@Module({
  imports: [AnalyticsModule],
  controllers: [AiController],
  providers: [AiService, DiagnosisService, LlmClient],
})
export class AiModule {}
