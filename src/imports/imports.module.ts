import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';
import { StructureExportService } from './structure-export.service';

@Module({
  imports: [PrismaModule, AuthorizationModule],
  controllers: [ImportsController],
  providers: [ImportsService, StructureExportService],
})
export class ImportsModule {}
