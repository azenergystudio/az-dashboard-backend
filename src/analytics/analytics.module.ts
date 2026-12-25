import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { AnalyticsController } from './analytics.controller';
import { EnergyService } from './energy.service';
import { AlertsService } from './alerts.service';
import { ReportsService } from './reports.service';

@Module({
  imports: [PrismaModule],
  controllers: [AnalyticsController],
  providers: [EnergyService, AlertsService, ReportsService],
  exports: [EnergyService, AlertsService, ReportsService],
})
export class AnalyticsModule {}
