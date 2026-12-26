import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { PredictedCategoriesController } from './predicted-categories.controller';
import { PredictedCategoriesService } from './predicted-categories.service';

@Module({
  imports: [PrismaModule, AuthorizationModule],
  controllers: [PredictedCategoriesController],
  providers: [PredictedCategoriesService],
})
export class PredictedCategoriesModule {}
