import { ResourceTypesModule } from './resource-types/resource-types.module';
import { SchematicsModule } from './schematics/schematics.module';
import { CustomThemesModule } from './custom-themes/custom-themes.module';
import { PredictedCategoriesModule } from './predicted-categories/predicted-categories.module';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import * as Joi from 'joi';

import { AppController } from './app.controller';
import { AppService } from './app.service';

import { PrismaModule } from './prisma/prisma.module';

import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { OrganizationsModule } from './organizations/organizations.module';
import { BuildingsModule } from './buildings/buildings.module';
import { FloorsModule } from './floors/floors.module';
import { RoomsModule } from './rooms/rooms.module';
import { DeviceTypesModule } from './device-types/device-types.module';
import { DevicesModule } from './devices/devices.module';
import { EquipmentTypesModule } from './equipment-types/equipment-types.module';
import { EquipmentsModule } from './equipments/equipments.module';
import { EquipmentDeviceMappingsModule } from './equipment-device-mappings/equipment-device-mappings.module';
import { ParametersModule } from './parameters/parameters.module';
import { ReadingsModule } from './readings/readings.module';
import { ParameterTemplatesModule } from './parameter-templates/parameter-templates.module';
import { SupportModule } from './support/support.module';
import { ImportsModule } from './imports/imports.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { AiModule } from './ai/ai.module';
import { AssetLinksModule } from './asset-links/asset-links.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { APP_GUARD } from '@nestjs/core';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { PermissionGuard } from './auth/guards/permission.guard';
import { AuthorizationModule } from './authorization/authorization.module';
import { SensorsModule } from './sensors/sensors.module';
import { LightingModule } from './lighting/lighting.module';
import { LightingInstallationsModule } from './lighting-installations/lighting-installations.module';
import { DeploymentModule } from './deployments/deployment.module';
import { PlatformConfigurationModule } from './platform-configuration/platform-configuration.module';
import { TenancyModule } from './tenancy/tenancy.module';
import { RolesModule } from './roles/roles.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { AlertRulesModule } from './alert-rules/alert-rules.module';
import { PredictedDataModule } from './predicted-data/predicted-data.module';
import { PermissionsModule } from './permissions/permissions.module';
import { RolePermissionsModule } from './role-permissions/role.permissions.module';
import { UserPermissionsModule } from './user-permission/user-permissions.module';
import { DeviceRoomMappingsModule } from './device-room/device-room-mappings.module';
import { PrivacyModule } from './privacy/privacy.module';
import { UtilityDataModule } from './utility-data/utility-data.module';
import { LiveImportsModule } from './live-imports/live-imports.module';

@Module({
  imports: [
    ResourceTypesModule,
    SchematicsModule,
    CustomThemesModule,
    PredictedCategoriesModule,
    ConfigModule.forRoot({
      isGlobal: true,

      validationSchema: Joi.object({
        DATABASE_URL: Joi.string().required(),

        JWT_SECRET: Joi.string().required(),
        JWT_EXPIRES_IN: Joi.string().required(),

        JWT_REFRESH_SECRET: Joi.string().required(),
        JWT_REFRESH_EXPIRES_IN: Joi.string().required(),
      }),
    }),

    PrismaModule,
    SupportModule,
    TenancyModule,
    AuthModule,
    RolesModule,
    AnalyticsModule,
    AlertRulesModule,
    PredictedDataModule,
    UtilityDataModule,
    LiveImportsModule,
    AuthorizationModule,
    // These controllers existed but were never registered, so their routes answered 404.
    PermissionsModule,
    RolePermissionsModule,
    UserPermissionsModule,
    DeviceRoomMappingsModule,
    PrivacyModule,
    UsersModule,
    OrganizationsModule,
    BuildingsModule,
    FloorsModule,
    RoomsModule,
    DeviceTypesModule,
    DevicesModule,
    EquipmentTypesModule,
    EquipmentsModule,
    EquipmentDeviceMappingsModule,
    ParametersModule,
    ReadingsModule,
    ParameterTemplatesModule,
    ImportsModule,
    DashboardModule,
    LightingInstallationsModule,
    LightingModule,
    SensorsModule,
    AiModule,
    AssetLinksModule,
    IngestionModule,
    DeploymentModule,
    PlatformConfigurationModule,
  ],

  controllers: [AppController],

  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionGuard,
    },
    AppService,
  ],
})
export class AppModule {}
