import { Module } from '@nestjs/common';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';
import { DatabaseProvisioningService } from './database-provisioning.service';

@Module({
  controllers: [OrganizationsController],
  providers: [OrganizationsService, DatabaseProvisioningService],
})
export class OrganizationsModule {}
