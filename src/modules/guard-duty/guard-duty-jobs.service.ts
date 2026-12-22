import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GuardAccessService } from './guard-access.service.js';
import { GuardDutyService } from './guard-duty.service.js';

/**
 * Periodic guard-duty maintenance:
 *   - expired temporary gate access is revoked automatically,
 *   - long-running active duty sessions are flagged and the guard is notified.
 * Runs on an in-process timer, like the visit jobs. Move it to a queue worker
 * when the API runs as several instances.
 */
@Injectable()
export class GuardDutyJobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GuardDutyJobsService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly config: ConfigService,
    private readonly access: GuardAccessService,
    private readonly duty: GuardDutyService,
  ) {}

  onModuleInit(): void {
    const interval = Number(
      this.config.get<string>('GUARD_DUTY_JOB_INTERVAL_MS') ?? 60_000,
    );
    this.timer = setInterval(
      () => void this.runOnce().catch((error) => this.logger.error(error)),
      Math.max(15_000, interval),
    );
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async runOnce(now = new Date()): Promise<{
    expiredAccess: number;
    flaggedSessions: number;
  }> {
    if (this.running) return { expiredAccess: 0, flaggedSessions: 0 };
    this.running = true;
    try {
      const expiredAccess = await this.access.expireTemporaryAccess(now);
      const flaggedSessions = await this.duty.flagLongSessions(now);
      return { expiredAccess, flaggedSessions };
    } finally {
      this.running = false;
    }
  }
}
