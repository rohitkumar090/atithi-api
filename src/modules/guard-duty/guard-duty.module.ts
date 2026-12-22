import { Module } from '@nestjs/common';
import { PermissionGuard } from '../../common/permission.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { GuardAccessController } from './guard-access.controller.js';
import { GuardAccessService } from './guard-access.service.js';
import { GuardDutyJobsService } from './guard-duty-jobs.service.js';
import { GuardDutyController } from './guard-duty.controller.js';
import { GuardDutyService } from './guard-duty.service.js';
import { LocationQrController } from './location-qr.controller.js';
import { LocationQrService } from './location-qr.service.js';

@Module({
  imports: [AuthModule],
  controllers: [
    GuardDutyController,
    GuardAccessController,
    LocationQrController,
  ],
  providers: [
    GuardAccessService,
    LocationQrService,
    GuardDutyService,
    GuardDutyJobsService,
    PermissionGuard,
  ],
  exports: [GuardAccessService, LocationQrService, GuardDutyService],
})
export class GuardDutyModule {}
