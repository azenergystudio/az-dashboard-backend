import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { ReadingsModule } from '../readings/readings.module';
import { LiveImportsController } from './live-imports.controller';
import { LiveImportsService } from './live-imports.service';

@Module({
  imports: [PrismaModule, AuthorizationModule, ReadingsModule],
  controllers: [LiveImportsController],
  providers: [LiveImportsService],
})
export class LiveImportsModule {}
