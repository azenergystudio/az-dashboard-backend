import { Module } from '@nestjs/common';

import { AnalyticsModule } from '../analytics/analytics.module';
import { AlertRulesController } from './alert-rules.controller';
import { AlertRulesService } from './alert-rules.service';
import { AlertEngineService } from './alert-engine.service';
import { AlertMailerService } from './alert-mailer.service';

@Module({
  imports: [AnalyticsModule],
  controllers: [AlertRulesController],
  providers: [AlertRulesService, AlertEngineService, AlertMailerService],
  exports: [AlertRulesService],
})
export class AlertRulesModule {}
