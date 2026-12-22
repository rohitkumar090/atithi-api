import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BackupEventsService } from './backup-events.service.js';
import { BackupProcessService } from './backup-process.service.js';
import { BackupService } from './backup.service.js';
import {
  computeNextRun,
  retentionClassForFrequency,
  type BackupFrequencyValue,
} from './backup-schedule.util.js';

const RETRY_DELAY_MS = 5 * 60 * 1000;
const RETENTION_INTERVAL_MS = 23 * 60 * 60 * 1000;

/**
 * Runs scheduled backups and retention cleanup inside the API process.
 * Every schedule is claimed with a conditional update so a repeated tick or a
 * second process cannot execute the same due schedule twice.
 */
@Injectable()
export class BackupJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupJobsService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly backups: BackupService,
    private readonly process: BackupProcessService,
    private readonly events: BackupEventsService,
  ) {}

  onModuleInit(): void {
    const interval = Number(
      this.config.get<string>('BACKUP_JOB_INTERVAL_MS') ?? 30_000,
    );
    this.timer = setInterval(
      () => void this.runOnce().catch((error) => this.logger.error(error)),
      Math.max(10_000, interval),
    );
    this.timer.unref();
    void this.runOnce().catch((error) => this.logger.error(error));
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(now = new Date()): Promise<{
    schedulesRun: number;
    retentionDeleted: number;
  }> {
    if (this.running) return { schedulesRun: 0, retentionDeleted: 0 };
    this.running = true;
    let schedulesRun = 0;
    let retentionDeleted = 0;
    try {
      schedulesRun = await this.runDueSchedules(now);
      retentionDeleted = await this.maybeRunRetention(now);
      return { schedulesRun, retentionDeleted };
    } finally {
      this.running = false;
    }
  }

  private async runDueSchedules(now: Date): Promise<number> {
    if (this.process.isRestoreActive()) return 0;
    const due = await this.prisma.databaseBackupSchedule.findMany({
      where: { isEnabled: true, nextRunAt: { lte: now } },
      orderBy: { nextRunAt: 'asc' },
      take: 5,
    });
    let executed = 0;
    for (const schedule of due) {
      if (this.process.isRestoreActive()) break;
      const frequency = schedule.frequency as BackupFrequencyValue;
      const nextRunAt = computeNextRun(
        frequency,
        schedule.executionTime,
        schedule.timeZone,
        now,
      );
      const claimed = await this.prisma.databaseBackupSchedule.updateMany({
        where: {
          id: schedule.id,
          isEnabled: true,
          nextRunAt: schedule.nextRunAt,
        },
        data: { nextRunAt },
      });
      if (claimed.count !== 1) continue;

      const startedAt = new Date();
      let backupId: string | null = null;
      try {
        const record = await this.backups.enqueueBackup({
          backupName: `${schedule.name} - ${startedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`,
          description: `Scheduled backup (${schedule.frequency}, ${schedule.timeZone})`,
          createdById: schedule.createdById,
          scheduleId: schedule.id,
          retentionClass: retentionClassForFrequency(frequency),
          encrypted: this.process.encryptionAvailable(),
          actor: null,
        });
        backupId = record.id;
        const result = await this.process.runBackup(record.id, null);
        const failed = !result || result.status !== 'SUCCESS';
        const failureReason =
          result?.failureReason ?? 'Backup worker returned no result';
        const hasRetry = failed && schedule.retryCount < 1;
        await this.prisma.databaseBackupSchedule
          .update({
            where: { id: schedule.id },
            data: {
              lastRunAt: startedAt,
              lastBackupId: record.id,
              lastStatus: failed ? 'FAILED' : 'SUCCESS',
              lastError: failed ? failureReason.slice(0, 500) : null,
              ...(hasRetry
                ? {
                    retryCount: { increment: 1 },
                    nextRunAt: new Date(Date.now() + RETRY_DELAY_MS),
                  }
                : { retryCount: 0 }),
            },
          })
          .catch(() => undefined);
        await this.events.activity({
          actorId: schedule.createdById,
          backupId: record.id,
          scheduleId: schedule.id,
          eventType: 'SCHEDULE_EXECUTED',
          summary: failed
            ? `Scheduled backup "${schedule.name}" failed${hasRetry ? ' (retry scheduled in 5 minutes)' : ''}`
            : `Scheduled backup "${schedule.name}" completed`,
          metadata: {
            scheduleId: schedule.id,
            scheduleName: schedule.name,
            frequency: schedule.frequency,
            outcome: failed ? 'FAILED' : 'SUCCESS',
            retryScheduled: hasRetry,
          },
        });
        executed += 1;
      } catch (error) {
        const reason =
          error instanceof Error ? error.message : 'Scheduled backup error';
        this.logger.error(`Scheduled backup "${schedule.name}" failed: ${reason}`);
        const hasRetry = schedule.retryCount < 1;
        await this.prisma.databaseBackupSchedule
          .update({
            where: { id: schedule.id },
            data: {
              lastRunAt: startedAt,
              lastBackupId: backupId,
              lastStatus: 'FAILED',
              lastError: reason.slice(0, 500),
              ...(hasRetry
                ? {
                    retryCount: { increment: 1 },
                    nextRunAt: new Date(Date.now() + RETRY_DELAY_MS),
                  }
                : { retryCount: 0 }),
            },
          })
          .catch(() => undefined);
      }
    }
    return executed;
  }

  private async maybeRunRetention(now: Date): Promise<number> {
    if (this.process.isRestoreActive()) return 0;
    const config = await this.prisma.databaseBackupRetention.findUnique({
      where: { id: 'default' },
    });
    if (config && !config.autoDeleteEnabled) return 0;
    if (
      config?.lastRunAt &&
      now.getTime() - config.lastRunAt.getTime() < RETENTION_INTERVAL_MS
    ) {
      return 0;
    }
    try {
      const result = await this.backups.runRetention(null);
      return result.deleted;
    } catch (error) {
      this.logger.error(
        `Backup retention cleanup failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return 0;
    }
  }
}
