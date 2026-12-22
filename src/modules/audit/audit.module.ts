import { Module } from '@nestjs/common';
import { PermissionGuard } from '../../common/permission.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuditController } from './audit.controller.js';
import { AuditService } from './audit.service.js';

@Module({
  imports: [AuthModule],
  controllers: [AuditController],
  providers: [AuditService, PermissionGuard],
  exports: [AuditService],
})
export class AuditModule {}
