import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { VisitAccessService } from './visit-access.service.js';
import { VisitNotificationService } from './visit-notification.service.js';

/**
 * Scheduled visit maintenance.
 *
 * The jobs run on a timer inside the API process; every alert is deduplicated
 * with a stored flag or a notification dedupe key, so a restart or a repeated
 * tick never produces a second message. Move the timer to a queue worker when
 * the deployment runs more than one API instance.
 */
@Injectable()
export class VisitJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VisitJobsService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: VisitAccessService,
    private readonly notifications: VisitNotificationService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    const interval = Number(
      this.config.get<string>('VISIT_JOB_INTERVAL_MS') ?? 60_000,
    );
    this.timer = setInterval(
      () => void this.runOnce().catch((error) => this.logger.error(error)),
      Math.max(15_000, interval),
    );
    this.timer.unref();
    void this.runOnce().catch((error) => this.logger.error(error));
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(now = new Date()): Promise<{
    overstay: number;
    mainGateOverstay: number;
    expired: number;
    cleaned: number;
  }> {
    if (this.running) {
      return { overstay: 0, mainGateOverstay: 0, expired: 0, cleaned: 0 };
    }
    this.running = true;
    try {
      const overstay = await this.flagDepartmentOverstay(now);
      const mainGateOverstay = await this.flagMainGateOverstay(now);
      const expired = await this.expirePendingRequests(now);
      const cleaned = await this.cleanupRejectedVisits(now);
      return { overstay, mainGateOverstay, expired, cleaned };
    } finally {
      this.running = false;
    }
  }

  private async flagDepartmentOverstay(now: Date): Promise<number> {
    const rows = await this.prisma.visitDepartmentAccess.findMany({
      where: {
        status: 'INSIDE',
        overstayFlaggedAt: null,
        expectedDepartureAt: { lt: now },
      },
      take: 50,
      include: {
        visit: {
          select: {
            id: true,
            visitNumber: true,
            visitorName: true,
            visitorEmail: true,
            hostUserId: true,
            host: { select: { fullName: true } },
          },
        },
        department: { select: { id: true, name: true } },
        location: { select: { name: true } },
      },
    });

    let flagged = 0;
    for (const row of rows) {
      const expected = row.expectedDepartureAt as Date;
      const minutes = Math.max(
        1,
        Math.round((now.getTime() - expected.getTime()) / 60_000),
      );
      const claimed = await this.prisma.visitDepartmentAccess.updateMany({
        where: { id: row.id, overstayFlaggedAt: null },
        data: { overstayFlaggedAt: now },
      });
      if (claimed.count !== 1) continue;
      flagged += 1;

      await this.notifications.notify(
        [row.visit.hostUserId],
        {
          category: 'visit.overstay',
          title: 'Visitor overstay in department',
          message: `${row.visit.visitorName} (${row.visit.visitNumber}), hosted by ${row.visit.host.fullName}, is ${minutes} minutes past the ${row.department.name} departure time.`,
          visitId: row.visitId,
          dedupeKey: `overstay:${row.id}`,
        },
      );
      await this.notifications.sendEmail(
        row.visit.visitorEmail,
        'Your visit is over the expected time',
        `Visit ${row.visit.visitNumber}: you are ${minutes} minutes past the expected departure from ${row.department.name}. Please contact your host or the department guard.`,
      );
      await this.prisma.visitActivityLog.create({
        data: {
          visitId: row.visitId,
          eventType: 'visit.overstay.department',
          summary: `Overstay alert: ${minutes} minutes past ${row.department.name} departure`,
          metadata: { departmentAccessId: row.id },
        },
      });
    }
    return flagged;
  }

  private async flagMainGateOverstay(now: Date): Promise<number> {
    const rows = await this.prisma.visit.findMany({
      where: {
        status: 'CHECKED_IN',
        mainGateOverstayFlaggedAt: null,
        expectedDepartureAt: { lt: now },
        deletedAt: null,
      },
      take: 50,
      select: {
        id: true,
        visitNumber: true,
        visitorName: true,
        hostUserId: true,
        host: { select: { fullName: true } },
        department: { select: { name: true } },
        mainGateLocationId: true,
        expectedDepartureAt: true,
      },
    });

    let flagged = 0;
    for (const visit of rows) {
      const claimed = await this.prisma.visit.updateMany({
        where: { id: visit.id, mainGateOverstayFlaggedAt: null },
        data: { mainGateOverstayFlaggedAt: now },
      });
      if (claimed.count !== 1) continue;
      flagged += 1;
      const guards = await this.access.usersAssignedToLocation(
        visit.mainGateLocationId,
      );
      await this.notifications.notify([...guards, visit.hostUserId], {
        category: 'visit.overstay',
        title: 'Visitor overstay at the main gate',
        message: `${visit.visitorName} (${visit.visitNumber}), hosted by ${visit.host.fullName} from ${visit.department.name}, passed the approved main gate departure time.`,
        visitId: visit.id,
        dedupeKey: `main-gate-overstay:${visit.id}`,
      });
      await this.prisma.visitActivityLog.create({
        data: {
          visitId: visit.id,
          eventType: 'visit.overstay.main_gate',
          summary: 'Main gate departure time passed without checkout',
        },
      });
    }
    return flagged;
  }

  private async expirePendingRequests(now: Date): Promise<number> {
    const hours = Number(
      this.config.get<string>('VISIT_PENDING_EXPIRY_HOURS') ?? 24,
    );
    const cutoff = new Date(now.getTime() - Math.max(1, hours) * 3_600_000);
    const rows = await this.prisma.visit.findMany({
      where: {
        status: 'PENDING_APPROVAL',
        approvalRequestedAt: { lt: cutoff },
        deletedAt: null,
      },
      take: 50,
      select: {
        id: true,
        visitNumber: true,
        visitorName: true,
        hostUserId: true,
        createdByUserId: true,
      },
    });
    let expired = 0;
    for (const visit of rows) {
      const claimed = await this.prisma.visit.updateMany({
        where: { id: visit.id, status: 'PENDING_APPROVAL' },
        data: { status: 'EXPIRED' },
      });
      if (claimed.count !== 1) continue;
      expired += 1;
      await this.prisma.visitActivityLog.create({
        data: {
          visitId: visit.id,
          eventType: 'visit.expired',
          summary: `Request expired after ${hours} hours without a decision`,
        },
      });
      await this.notifications.notify(
        [visit.hostUserId, visit.createdByUserId],
        {
          category: 'visit.expired',
          title: 'Visitor request expired',
          message: `The request for ${visit.visitorName} (${visit.visitNumber}) expired without a decision.`,
          visitId: visit.id,
          dedupeKey: `expired:${visit.id}`,
        },
      );
    }
    return expired;
  }

  private async cleanupRejectedVisits(now: Date): Promise<number> {
    const minutes = Number(
      this.config.get<string>('VISIT_REJECTED_RETENTION_MINUTES') ?? 60,
    );
    const cutoff = new Date(now.getTime() - Math.max(1, minutes) * 60_000);
    const rows = await this.prisma.visit.findMany({
      where: {
        status: 'REJECTED',
        rejectedAt: { lt: cutoff },
        deletedAt: null,
      },
      take: 50,
      select: {
        id: true,
        visitNumber: true,
        visitorName: true,
        rejectionReason: true,
        rejectedAt: true,
        rejectedByUserId: true,
      },
    });

    let cleaned = 0;
    for (const visit of rows) {
      // Keep the rejection in the audit log before the row is removed.
      await this.prisma.auditLog.create({
        data: {
          actorId: visit.rejectedByUserId,
          action: 'visit.rejected.cleanup',
          entityType: 'Visit',
          entityId: visit.id,
          summary: {
            visitNumber: visit.visitNumber,
            visitorName: visit.visitorName,
            rejectionReason: visit.rejectionReason,
            rejectedAt: visit.rejectedAt?.toISOString() ?? null,
            retentionMinutes: minutes,
          },
          ...auditRequestMetadata(),
        },
      });
      await this.prisma.visit.delete({ where: { id: visit.id } });
      cleaned += 1;
    }
    return cleaned;
  }
}
