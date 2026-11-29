import { Module } from '@nestjs/common';
import { FloorsController } from './floors.controller';
import { FloorsService } from './floors.service';
import { FloorPlanStorage } from './floor-plan.storage';
import { AuthorizationModule } from '../authorization/authorization.module';

@Module({
  imports: [AuthorizationModule],
  controllers: [FloorsController],
  providers: [FloorsService, FloorPlanStorage],
})
export class FloorsModule {}
