import { Global, Module } from '@nestjs/common';

import { SupportAccessService } from './support-access.service';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

/** Global so tenancy, auth and users can check support access. */
@Global()
@Module({
  controllers: [SupportController],
  providers: [SupportAccessService, SupportService],
  exports: [SupportAccessService],
})
export class SupportModule {}
