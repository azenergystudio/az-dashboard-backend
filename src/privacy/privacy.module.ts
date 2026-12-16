import { Module } from '@nestjs/common';

import { PasswordService } from '../auth/services/password.service';
import { PrivacyController } from './privacy.controller';
import { PrivacyService } from './privacy.service';

@Module({
  controllers: [PrivacyController],
  providers: [PrivacyService, PasswordService],
})
export class PrivacyModule {}
