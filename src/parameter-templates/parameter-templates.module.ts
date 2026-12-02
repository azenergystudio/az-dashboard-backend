import { Module } from '@nestjs/common';
import { ParameterTemplatesController } from './parameter-templates.controller';
import { ParameterTemplatesService } from './parameter-templates.service';

@Module({
  controllers: [ParameterTemplatesController],
  providers: [ParameterTemplatesService],
})
export class ParameterTemplatesModule {}
