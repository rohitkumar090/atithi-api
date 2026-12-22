import { Module } from '@nestjs/common';
import { PermissionGuard } from '../../common/permission.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { EmailModule } from '../email/email.module.js';
import { BackupController } from './backup.controller.js';
import { BackupEventsService } from './backup-events.service.js';
import { BackupJobsService } from './backup-jobs.service.js';
import { BackupProcessService } from './backup-process.service.js';
import { BackupService } from './backup.service.js';

@Module({
  imports: [AuthModule, EmailModule],
  controllers: [BackupController],
  providers: [
    BackupService,
    BackupProcessService,
    BackupEventsService,
    BackupJobsService,
    PermissionGuard,
  ],
  exports: [BackupService],
})
export class DatabaseBackupModule {}
