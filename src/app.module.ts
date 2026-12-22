import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import configuration from './config/configuration.js';
import { validateEnvironment } from './config/env.validation.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { HealthModule } from './health/health.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { RolesPermissionsModule } from './modules/roles-permissions/roles.module.js';
import { OrganizationModule } from './modules/organization/organization.module.js';
import { MasterDataModule } from './modules/master-data/master-data.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { TrashModule } from './modules/trash/trash.module.js';
import { VisitsModule } from './modules/visits/visits.module.js';
import { GuardDutyModule } from './modules/guard-duty/guard-duty.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { DatabaseBackupModule } from './modules/database-backup/backup.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [configuration],
      validate: validateEnvironment,
    }),
    PrismaModule,
    HealthModule,
    AuthModule,
    UsersModule,
    RolesPermissionsModule,
    OrganizationModule,
    MasterDataModule,
    AuditModule,
    TrashModule,
    GuardDutyModule,
    VisitsModule,
    DashboardModule,
    DatabaseBackupModule,
  ],
})
export class AppModule {}
