import { Module } from '@nestjs/common';
import { PermissionGuard } from '../../common/permission.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { EmailModule } from '../email/email.module.js';
import { GuardDutyModule } from '../guard-duty/guard-duty.module.js';
import { VisitsNotificationsController } from './notifications.controller.js';
import { PublicVisitsController } from './public-visits.controller.js';
import { VisitAccessService } from './visit-access.service.js';
import { VisitJobsService } from './visit-jobs.service.js';
import { VisitNotificationService } from './visit-notification.service.js';
import { VisitPassService } from './visit-pass.service.js';
import { VisitsRealtimeService } from './visits-realtime.service.js';
import { VisitsController } from './visits.controller.js';
import { VisitsService } from './visits.service.js';

@Module({
  imports: [AuthModule, EmailModule, GuardDutyModule],
  controllers: [
    VisitsController,
    PublicVisitsController,
    VisitsNotificationsController,
  ],
  providers: [
    VisitsService,
    VisitAccessService,
    VisitNotificationService,
    VisitPassService,
    VisitsRealtimeService,
    VisitJobsService,
    PermissionGuard,
  ],
  exports: [VisitAccessService],
})
export class VisitsModule {}
