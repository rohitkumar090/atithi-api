import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { auditRequestMetadata } from '../../common/audit-request-context.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { EmailService } from '../email/email.service.js';
import type { BackupActor } from './backup.types.js';

interface ActivityInput {
  actorId?: string | null;
  backupId?: string | null;
  scheduleId?: string | null;
  eventType: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class BackupEventsService {
  private readonly logger = new Logger(BackupEventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly config: ConfigService,
  ) {}

  async activity(input: ActivityInput): Promise<void> {
    try {
      await this.prisma.databaseBackupActivity.create({
        data: {
          actorId: input.actorId ?? null,
          backupId: input.backupId ?? null,
          scheduleId: input.scheduleId ?? null,
          eventType: input.eventType,
          summary: input.summary.slice(0, 500),
          metadata: (input.metadata ?? undefined) as object | undefined,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not record backup activity: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  async audit(
    actorId: string | null,
    action: string,
    entityType: string,
    entityId: string | null,
    summary: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actorId,
          action,
          entityType,
          entityId,
          summary: summary as object,
          ...auditRequestMetadata(),
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not record audit log: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  /**
   * In-app notification for administrators who can view backups, plus the
   * acting user. Email is attempted only when SMTP is configured.
   */
  async notify(
    actor: BackupActor | null,
    input: {
      title: string;
      message: string;
      entityId?: string | null;
      category: string;
    },
  ): Promise<void> {
    try {
      const assignments = await this.prisma.userRoleAssignment.findMany({
        where: {
          isActive: true,
          user: { status: 'ACTIVE', deletedAt: null },
          role: {
            isActive: true,
            deletedAt: null,
            OR: [
              { code: 'SUPER_ADMIN' },
              {
                permissions: {
                  some: { permission: { code: 'database_backup.view' } },
                },
              },
            ],
          },
        },
        distinct: ['userId'],
        select: { userId: true },
      });
      const recipients = new Set(assignments.map((item) => item.userId));
      if (actor?.id) recipients.add(actor.id);
      if (recipients.size > 0) {
        await this.prisma.notification.createMany({
          data: Array.from(recipients).map((recipientUserId) => ({
            recipientUserId,
            category: input.category,
            title: input.title.slice(0, 180),
            message: input.message.slice(0, 1000),
            entityType: 'DatabaseBackup',
            entityId: input.entityId ?? null,
          })),
        });
      }
    } catch (error) {
      this.logger.warn(
        `Could not create backup notification: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }

    // Email is delivered in the background so a slow or unavailable SMTP
    // server never delays backup/restore completion or holds operation locks.
    if (actor?.email && this.email.isConfigured()) {
      const recipient = actor.email;
      const text = `${input.message}\n\nOpen ${this.config.get<string>('FRONTEND_URL') ?? 'Atithi'} to review backup activity.`;
      void this.email
        .sendNotification(recipient, input.title, text)
        .catch((error: unknown) => {
          this.logger.warn(
            `Could not email backup notification: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        });
    }
  }
}
