import { Module } from '@nestjs/common';

import { AnalyticsModule } from '../analytics/analytics.module';
import { AlertRulesModule } from '../alert-rules/alert-rules.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { DiagnosisService } from './diagnosis.service';
import { LlmClient } from './llm.client';
import { OptimizationService } from './optimization.service';

@Module({
  imports: [AnalyticsModule, AlertRulesModule],
  controllers: [AiController],
  providers: [AiService, DiagnosisService, LlmClient, OptimizationService],
})
export class AiModule {}
