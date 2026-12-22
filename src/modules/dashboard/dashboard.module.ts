import { Module } from '@nestjs/common';
import { PermissionGuard } from '../../common/permission.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { VisitsModule } from '../visits/visits.module.js';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

@Module({
  imports: [AuthModule, VisitsModule],
  controllers: [DashboardController],
  providers: [DashboardService, PermissionGuard],
})
export class DashboardModule {}
