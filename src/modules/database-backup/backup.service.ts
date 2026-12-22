import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  BackupFrequency,
  BackupRetentionClass,
  DatabaseBackupRetention,
  Prisma,
} from '@prisma/client';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { verifyPassword } from '../auth/auth.service.js';
import { BackupEventsService } from './backup-events.service.js';
import { BackupProcessService } from './backup-process.service.js';
import {
  computeNextRun,
  isValidTimeZone,
  retentionClassForFrequency,
  type BackupFrequencyValue,
} from './backup-schedule.util.js';
import {
  APP_VERSION,
  BACKUP_PERMISSIONS,
  RESTORE_CONFIRMATION_PHRASE,
  serializeBackup,
} from './backup.types.js';
import type {
  CreateBackupDto,
  CreateScheduleDto,
  RestoreBackupDto,
  UpdateRetentionDto,
  UpdateScheduleDto,
} from './backup.dto.js';

const DAY_MS = 24 * 60 * 60 * 1000;

interface EnqueueInput {
  backupName: string;
  description?: string | null;
  createdById: string | null;
  scheduleId?: string | null;
  retentionClass?: BackupRetentionClass;
  encrypted?: boolean;
  actor?: AuthenticatedUser | null;
}

@Injectable()
export class BackupService {
  private readonly logger = new Logger(BackupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly events: BackupEventsService,
    private readonly process: BackupProcessService,
  ) {}

  // ---------------------------------------------------------------------------
  // Overview, list, details
  // ---------------------------------------------------------------------------

  async overview() {
    const [
      total,
      success,
      failed,
      scheduledEnabled,
      scheduledTotal,
      lastSuccessful,
      storageAggregate,
      activeOperations,
      restoreRow,
    ] = await Promise.all([
      this.prisma.databaseBackup.count(),
      this.prisma.databaseBackup.count({ where: { status: 'SUCCESS' } }),
      this.prisma.databaseBackup.count({ where: { status: 'FAILED' } }),
      this.prisma.databaseBackupSchedule.count({ where: { isEnabled: true } }),
      this.prisma.databaseBackupSchedule.count(),
      this.prisma.databaseBackup.findFirst({
        where: { status: 'SUCCESS' },
        orderBy: { completedAt: 'desc' },
        include: { createdBy: { select: { id: true, fullName: true, email: true } } },
      }),
      this.prisma.databaseBackup.aggregate({
        where: { status: 'SUCCESS' },
        _sum: { fileSize: true },
      }),
      this.prisma.databaseBackup.count({
        where: {
          status: { in: ['QUEUED', 'IN_PROGRESS', 'VERIFYING', 'RESTORING'] },
        },
      }),
      this.prisma.databaseBackup.count({ where: { status: 'RESTORING' } }),
    ]);

    let toolsAvailable = true;
    let toolsMessage: string | null = null;
    try {
      await this.process.ensureTools();
    } catch (error) {
      toolsAvailable = false;
      toolsMessage =
        error instanceof Error ? error.message : 'PostgreSQL backup tools are not available';
    }

    const usedBytes = Number(storageAggregate._sum.fileSize ?? 0n);
    const quotaMb = Number(this.config.get<string>('BACKUP_STORAGE_QUOTA_MB') ?? '');
    const quotaBytes = Number.isFinite(quotaMb) && quotaMb > 0 ? quotaMb * 1024 * 1024 : null;

    return {
      stats: {
        total,
        success,
        failed,
        scheduledEnabled,
        scheduledTotal,
        lastSuccessful: lastSuccessful ? serializeBackup(lastSuccessful) : null,
        storageUsedBytes: usedBytes,
        activeOperations,
      },
      storage: {
        provider: 'LOCAL',
        providerLabel: 'Local private server storage',
        destinations: [{ value: 'LOCAL', label: 'Local private server storage' }],
        usedBytes,
        quotaBytes,
        usedPercent:
          quotaBytes && quotaBytes > 0
            ? Math.min(100, Math.round((usedBytes / quotaBytes) * 100))
            : null,
      },
      encryptionAvailable: this.process.encryptionAvailable(),
      toolsAvailable,
      toolsMessage,
      restoreActive: this.process.isRestoreActive() || restoreRow > 0,
      serverTime: new Date().toISOString(),
    };
  }

  async list(params: {
    page?: string;
    limit?: string;
    search?: string;
    status?: string;
    type?: string;
    from?: string;
    to?: string;
    sort?: string;
  }) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 10));
    const where: Prisma.DatabaseBackupWhereInput = {};
    const and: Prisma.DatabaseBackupWhereInput[] = [];
    const search = params.search?.trim();
    if (search) {
      and.push({
        OR: [
          { backupName: { contains: search, mode: 'insensitive' } },
          { backupUuid: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    const allowedStatuses = [
      'QUEUED',
      'IN_PROGRESS',
      'SUCCESS',
      'FAILED',
      'VERIFYING',
      'RESTORING',
      'CANCELLED',
    ];
    if (params.status && allowedStatuses.includes(params.status)) {
      and.push({
        status: params.status as
          | 'QUEUED'
          | 'IN_PROGRESS'
          | 'SUCCESS'
          | 'FAILED'
          | 'VERIFYING'
          | 'RESTORING'
          | 'CANCELLED',
      });
    }
    if (params.type === 'FULL') and.push({ backupType: 'FULL' });
    if (params.from) {
      const from = new Date(params.from);
      if (!Number.isNaN(from.getTime())) and.push({ createdAt: { gte: from } });
    }
    if (params.to) {
      const to = new Date(params.to);
      if (!Number.isNaN(to.getTime())) {
        to.setHours(23, 59, 59, 999);
        and.push({ createdAt: { lte: to } });
      }
    }
    if (and.length) where.AND = and;
    const orderBy: Prisma.DatabaseBackupOrderByWithRelationInput = {
      createdAt: params.sort === 'asc' ? 'asc' : 'desc',
    };
    const [rows, total] = await Promise.all([
      this.prisma.databaseBackup.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          createdBy: { select: { id: true, fullName: true, email: true } },
          schedule: { select: { id: true, name: true, frequency: true } },
        },
      }),
      this.prisma.databaseBackup.count({ where }),
    ]);
    return {
      items: rows.map((row) => serializeBackup(row)),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async details(id: string) {
    const record = await this.prisma.databaseBackup.findUnique({
      where: { id },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true } },
        schedule: { select: { id: true, name: true, frequency: true } },
        operations: {
          orderBy: { startedAt: 'desc' },
          take: 25,
          include: { actor: { select: { fullName: true } } },
        },
        activities: {
          orderBy: { createdAt: 'desc' },
          take: 25,
          include: { actor: { select: { fullName: true } } },
        },
      },
    });
    if (!record) throw new NotFoundException('Backup not found');
    const serialized = serializeBackup(record);
    return {
      ...serialized,
      operations: record.operations.map((operation) => ({
        ...operation,
        actorName: operation.actor?.fullName ?? 'System',
      })),
      activities: record.activities.map((activity) => ({
        ...activity,
        actorName: activity.actor?.fullName ?? 'System',
      })),
    };
  }

  // ---------------------------------------------------------------------------
  // Manual backup creation
  // ---------------------------------------------------------------------------

  private async staysAvailable(): Promise<void> {
    try {
      await this.process.ensureTools();
    } catch (error) {
      throw new ServiceUnavailableException(
        error instanceof Error
          ? error.message
          : 'PostgreSQL backup tools are not available on this server',
      );
    }
  }

  async enqueueBackup(input: EnqueueInput) {
    const backupUuid = this.process.newBackupUuid();
    const encrypted = Boolean(input.encrypted) && this.process.encryptionAvailable();
    const record = await this.prisma.databaseBackup.create({
      data: {
        backupUuid,
        backupName: input.backupName.trim(),
        description: input.description?.trim() || null,
        backupType: 'FULL',
        retentionClass: input.retentionClass ?? 'DAILY',
        databaseEngine: 'PostgreSQL',
        applicationVersion: APP_VERSION,
        storageProvider: 'LOCAL',
        storageKey: 'pending',
        encrypted,
        status: 'QUEUED',
        createdById: input.createdById,
        scheduleId: input.scheduleId ?? null,
      },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true } },
        schedule: { select: { id: true, name: true, frequency: true } },
      },
    });
    void this.process.runBackup(record.id, input.actor ?? null).catch((error) => {
      this.logger.error(
        `Backup worker crashed for ${backupUuid}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    });
    return record;
  }

  async createManualBackup(dto: CreateBackupDto, actor: AuthenticatedUser) {
    if (dto.encryption && !this.process.encryptionAvailable()) {
      throw new BadRequestException(
        'Backup encryption is requested but BACKUP_ENCRYPTION_KEY is not configured on the server',
      );
    }
    if (dto.scope && dto.scope !== 'FULL') {
      throw new BadRequestException('Only full database backup is supported');
    }
    await this.staysAvailable();
    const record = await this.enqueueBackup({
      backupName: dto.backupName,
      description: dto.description,
      createdById: actor.id,
      encrypted: dto.encryption,
      actor,
    });
    return serializeBackup(record);
  }

  // ---------------------------------------------------------------------------
  // Verify, delete, download
  // ---------------------------------------------------------------------------

  async verify(id: string, actor: AuthenticatedUser) {
    const backup = await this.prisma.databaseBackup.findUnique({ where: { id } });
    if (!backup) throw new NotFoundException('Backup not found');
    if (['QUEUED', 'IN_PROGRESS', 'RESTORING', 'VERIFYING'].includes(backup.status)) {
      throw new ConflictException('This backup is busy with another operation');
    }
    if (backup.status !== 'SUCCESS') {
      throw new ConflictException('Only successful backups can be verified');
    }
    return this.process.verifyBackup(id, actor);
  }

  async deleteBackup(id: string, actor: AuthenticatedUser) {
    const backup = await this.prisma.databaseBackup.findUnique({ where: { id } });
    if (!backup) throw new NotFoundException('Backup not found');
    if (['QUEUED', 'IN_PROGRESS', 'RESTORING', 'VERIFYING'].includes(backup.status)) {
      throw new ConflictException('This backup is busy with another operation');
    }
    if (this.process.isRestoreActive()) {
      throw new ConflictException('A database restore is in progress');
    }
    if (backup.storageKey && backup.storageKey !== 'pending') {
      try {
        const filePath = this.process.resolveStoragePath(backup.storageKey);
        const { rm } = await import('node:fs/promises');
        await rm(filePath, { force: true });
      } catch (error) {
        this.logger.warn(
          `Could not remove backup file: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }
    const startedAt = new Date();
    await this.prisma.databaseBackup.delete({ where: { id } });
    await this.prisma.databaseBackupOperation.create({
      data: {
        backupId: null,
        operationType: 'DELETE',
        status: 'SUCCESS',
        actorId: actor.id,
        startedAt,
        completedAt: new Date(),
        durationMs: Date.now() - startedAt.getTime(),
        message: `Backup ${backup.backupName} deleted`,
        details: {
          backupUuid: backup.backupUuid,
          backupName: backup.backupName,
          fileSize: Number(backup.fileSize),
        },
      },
    });
    await this.events.activity({
      actorId: actor.id,
      eventType: 'BACKUP_DELETED',
      summary: `${backup.backupName} (${backup.backupUuid}) deleted`,
      metadata: { backupUuid: backup.backupUuid, backupName: backup.backupName },
    });
    await this.events.audit(actor.id, 'database_backup.deleted', 'DatabaseBackup', id, {
      backupUuid: backup.backupUuid,
      backupName: backup.backupName,
    });
    return { success: true };
  }

  async download(id: string, actor: AuthenticatedUser) {
    const backup = await this.prisma.databaseBackup.findUnique({ where: { id } });
    if (!backup) throw new NotFoundException('Backup not found');
    if (backup.status !== 'SUCCESS' || backup.storageKey === 'pending') {
      throw new ConflictException('Only completed backups can be downloaded');
    }
    let opened;
    try {
      opened = await this.process.openDownloadStream(backup);
    } catch (error) {
      throw new NotFoundException(
        error instanceof Error ? error.message : 'Backup file is not available',
      );
    }
    await this.events.activity({
      actorId: actor.id,
      backupId: backup.id,
      eventType: 'BACKUP_DOWNLOADED',
      summary: `${backup.backupName} downloaded`,
      metadata: { backupUuid: backup.backupUuid },
    });
    await this.events.audit(actor.id, 'database_backup.downloaded', 'DatabaseBackup', backup.id, {
      backupUuid: backup.backupUuid,
    });
    return opened;
  }

  // ---------------------------------------------------------------------------
  // Restore
  // ---------------------------------------------------------------------------

  async startRestore(id: string, dto: RestoreBackupDto, actor: AuthenticatedUser) {
    const backup = await this.prisma.databaseBackup.findUnique({ where: { id } });
    if (!backup) throw new NotFoundException('Backup not found');
    if (backup.status !== 'SUCCESS') {
      throw new ConflictException('Only successful backups can be restored');
    }
    if (backup.integrityStatus === 'FAILED') {
      throw new ConflictException('This backup failed integrity verification and cannot be restored');
    }
    if (
      dto.confirmationPhrase.trim().toUpperCase() !== RESTORE_CONFIRMATION_PHRASE
    ) {
      throw new BadRequestException(
        `Type ${RESTORE_CONFIRMATION_PHRASE} exactly to confirm the restore`,
      );
    }
    const user = await this.prisma.user.findUnique({
      where: { id: actor.id },
      select: { passwordHash: true },
    });
    if (
      !user?.passwordHash ||
      !(await verifyPassword(dto.currentPassword, user.passwordHash))
    ) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    await this.staysAvailable();
    const activeRow = await this.prisma.databaseBackup.count({
      where: { status: 'RESTORING' },
    });
    if (activeRow > 0 || !this.process.acquireRestoreLock()) {
      throw new ConflictException('A database restore is already in progress');
    }
    try {
      const startedAt = new Date();
      await this.prisma.databaseBackup.update({
        where: { id },
        data: { status: 'RESTORING' },
      });
      await this.prisma.databaseBackupOperation.create({
        data: {
          backupId: id,
          operationType: 'RESTORE',
          status: 'STARTED',
          actorId: actor.id,
          startedAt,
        },
      });
      await this.events.audit(actor.id, 'database_backup.restore_started', 'DatabaseBackup', id, {
        backupUuid: backup.backupUuid,
      });
    } catch (error) {
      this.process.releaseRestoreLock();
      throw error;
    }
    void this.process.runRestore(id, actor).catch((error) => {
      this.process.releaseRestoreLock();
      this.logger.error(
        `Restore worker crashed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    });
    return { id, backupUuid: backup.backupUuid, status: 'RESTORING' };
  }

  // ---------------------------------------------------------------------------
  // Schedules
  // ---------------------------------------------------------------------------

  private serializeSchedule<T extends Record<string, unknown>>(row: T) {
    const createdBy = row.createdBy as { id: string; fullName: string } | null | undefined;
    const { createdBy: _createdBy, ...rest } = row;
    return {
      ...rest,
      createdByName: createdBy?.fullName ?? 'System',
    };
  }

  async listSchedules() {
    const rows = await this.prisma.databaseBackupSchedule.findMany({
      orderBy: { createdAt: 'desc' },
      include: { createdBy: { select: { id: true, fullName: true } } },
    });
    return { items: rows.map((row) => this.serializeSchedule(row)) };
  }

  private assertValidSchedule(frequency: string, timeZone: string) {
    if (!isValidTimeZone(timeZone)) {
      throw new BadRequestException('Time zone is not valid');
    }
    if (!['HOURLY_6', 'HOURLY_12', 'DAILY', 'WEEKLY', 'MONTHLY'].includes(frequency)) {
      throw new BadRequestException('Unsupported backup frequency');
    }
  }

  async createSchedule(dto: CreateScheduleDto, actor: AuthenticatedUser) {
    this.assertValidSchedule(dto.frequency, dto.timeZone);
    const isEnabled = dto.isEnabled ?? true;
    const nextRunAt = isEnabled
      ? computeNextRun(
          dto.frequency as BackupFrequencyValue,
          dto.executionTime,
          dto.timeZone,
        )
      : null;
    const created = await this.prisma.databaseBackupSchedule.create({
      data: {
        name: dto.name.trim(),
        frequency: dto.frequency as BackupFrequency,
        executionTime: dto.executionTime,
        timeZone: dto.timeZone,
        backupType: dto.backupType ?? 'FULL',
        storageDestination: dto.storageDestination ?? 'LOCAL',
        retentionDays: dto.retentionDays ?? 30,
        isEnabled,
        nextRunAt,
        createdById: actor.id,
      },
      include: { createdBy: { select: { id: true, fullName: true } } },
    });
    await this.events.activity({
      actorId: actor.id,
      scheduleId: created.id,
      eventType: 'SCHEDULE_UPDATED',
      summary: `Schedule "${created.name}" created (${created.frequency})`,
      metadata: { scheduleId: created.id, action: 'created' },
    });
    await this.events.audit(actor.id, 'database_backup.schedule.created', 'DatabaseBackupSchedule', created.id, {
      name: created.name,
      frequency: created.frequency,
    });
    return this.serializeSchedule(created);
  }

  async updateSchedule(id: string, dto: UpdateScheduleDto, actor: AuthenticatedUser) {
    const existing = await this.prisma.databaseBackupSchedule.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Schedule not found');
    const frequency = (dto.frequency ?? existing.frequency) as BackupFrequencyValue;
    const executionTime = dto.executionTime ?? existing.executionTime;
    const timeZone = dto.timeZone ?? existing.timeZone;
    this.assertValidSchedule(frequency, timeZone);
    const isEnabled = dto.isEnabled ?? existing.isEnabled;
    const timingChanged =
      frequency !== existing.frequency ||
      executionTime !== existing.executionTime ||
      timeZone !== existing.timeZone ||
      isEnabled !== existing.isEnabled;
    const nextRunAt = !isEnabled
      ? null
      : timingChanged || !existing.nextRunAt
        ? computeNextRun(frequency, executionTime, timeZone)
        : existing.nextRunAt;
    const updated = await this.prisma.databaseBackupSchedule.update({
      where: { id },
      data: {
        name: dto.name?.trim() ?? existing.name,
        frequency: frequency as BackupFrequency,
        executionTime,
        timeZone,
        backupType: dto.backupType ?? existing.backupType,
        storageDestination: dto.storageDestination ?? existing.storageDestination,
        retentionDays: dto.retentionDays ?? existing.retentionDays,
        isEnabled,
        nextRunAt,
      },
      include: { createdBy: { select: { id: true, fullName: true } } },
    });
    await this.events.activity({
      actorId: actor.id,
      scheduleId: id,
      eventType: 'SCHEDULE_UPDATED',
      summary: `Schedule "${updated.name}" updated${isEnabled ? '' : ' (paused)'}`,
      metadata: {
        scheduleId: id,
        action: isEnabled === existing.isEnabled ? 'updated' : isEnabled ? 'resumed' : 'paused',
      },
    });
    await this.events.audit(actor.id, 'database_backup.schedule.updated', 'DatabaseBackupSchedule', id, {
      name: updated.name,
      isEnabled,
    });
    return this.serializeSchedule(updated);
  }

  async deleteSchedule(id: string, actor: AuthenticatedUser) {
    const existing = await this.prisma.databaseBackupSchedule.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Schedule not found');
    await this.prisma.databaseBackupSchedule.delete({ where: { id } });
    await this.events.activity({
      actorId: actor.id,
      eventType: 'SCHEDULE_UPDATED',
      summary: `Schedule "${existing.name}" deleted`,
      metadata: { scheduleId: id, action: 'deleted' },
    });
    await this.events.audit(actor.id, 'database_backup.schedule.deleted', 'DatabaseBackupSchedule', null, {
      scheduleId: id,
      name: existing.name,
    });
    return { success: true };
  }

  // ---------------------------------------------------------------------------
  // Retention
  // ---------------------------------------------------------------------------

  async getRetentionConfig(): Promise<DatabaseBackupRetention> {
    return this.prisma.databaseBackupRetention.upsert({
      where: { id: 'default' },
      create: { id: 'default' },
      update: {},
    });
  }

  private retentionWindowDays(
    config: DatabaseBackupRetention,
    retentionClass: BackupRetentionClass,
  ): number {
    if (retentionClass === 'WEEKLY') return config.weeklyWeeks * 7;
    if (retentionClass === 'MONTHLY') return config.monthlyMonths * 30;
    return config.dailyDays;
  }

  async retentionPreview(config?: DatabaseBackupRetention) {
    const retention = config ?? (await this.getRetentionConfig());
    const now = new Date();
    const candidates = await this.prisma.databaseBackup.findMany({
      where: { status: 'SUCCESS' },
      orderBy: { completedAt: 'desc' },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true } },
        schedule: { select: { id: true, name: true, frequency: true } },
      },
    });
    const protectedIds = new Set<string>();
    const latest = candidates.slice(0, Math.max(0, retention.protectLatestCount));
    for (const item of latest) protectedIds.add(item.id);
    const latestSafety = candidates.find((item) => item.isSafetyBackup);
    if (latestSafety) protectedIds.add(latestSafety.id);

    const expired = candidates
      .filter((item) => !protectedIds.has(item.id))
      .filter((item) => {
        const windowDays = this.retentionWindowDays(retention, item.retentionClass);
        const cutoff = now.getTime() - windowDays * DAY_MS;
        return item.createdAt.getTime() < cutoff;
      })
      .map((item) => ({
        ...serializeBackup(item),
        retentionWindowDays: this.retentionWindowDays(retention, item.retentionClass),
      }));
    return expired;
  }

  async getRetention() {
    const config = await this.getRetentionConfig();
    const preview = await this.retentionPreview(config);
    return {
      config: {
        id: config.id,
        dailyDays: config.dailyDays,
        weeklyWeeks: config.weeklyWeeks,
        monthlyMonths: config.monthlyMonths,
        protectLatestCount: config.protectLatestCount,
        autoDeleteEnabled: config.autoDeleteEnabled,
        lastRunAt: config.lastRunAt,
        updatedAt: config.updatedAt,
      },
      preview,
    };
  }

  async updateRetention(dto: UpdateRetentionDto, actor: AuthenticatedUser) {
    await this.getRetentionConfig();
    const updated = await this.prisma.databaseBackupRetention.update({
      where: { id: 'default' },
      data: {
        dailyDays: dto.dailyDays,
        weeklyWeeks: dto.weeklyWeeks,
        monthlyMonths: dto.monthlyMonths,
        protectLatestCount: dto.protectLatestCount,
        autoDeleteEnabled: dto.autoDeleteEnabled,
        updatedById: actor.id,
      },
    });
    await this.events.activity({
      actorId: actor.id,
      eventType: 'RETENTION_UPDATED',
      summary: `Retention policy updated: daily ${updated.dailyDays}d, weekly ${updated.weeklyWeeks}w, monthly ${updated.monthlyMonths}m`,
      metadata: {
        dailyDays: updated.dailyDays,
        weeklyWeeks: updated.weeklyWeeks,
        monthlyMonths: updated.monthlyMonths,
        protectLatestCount: updated.protectLatestCount,
        autoDeleteEnabled: updated.autoDeleteEnabled,
      },
    });
    await this.events.audit(actor.id, 'database_backup.retention.updated', 'DatabaseBackupRetention', null, {
      dailyDays: updated.dailyDays,
      weeklyWeeks: updated.weeklyWeeks,
      monthlyMonths: updated.monthlyMonths,
      protectLatestCount: updated.protectLatestCount,
      autoDeleteEnabled: updated.autoDeleteEnabled,
    });
    return this.getRetention();
  }

  async runRetention(actorId: string | null): Promise<{ deleted: number }> {
    if (this.process.isRestoreActive()) return { deleted: 0 };
    const activeRestore = await this.prisma.databaseBackup.count({
      where: { status: 'RESTORING' },
    });
    if (activeRestore > 0) return { deleted: 0 };
    const config = await this.getRetentionConfig();
    if (!config.autoDeleteEnabled) return { deleted: 0 };
    const expired = await this.retentionPreview(config);
    let deleted = 0;
    const { rm } = await import('node:fs/promises');
    for (const item of expired) {
      const record = await this.prisma.databaseBackup.findUnique({
        where: { id: item.id },
      });
      if (!record || record.status !== 'SUCCESS') continue;
      // Re-check protection in case a concurrent restore started.
      if (this.process.isRestoreActive()) break;
      if (record.storageKey && record.storageKey !== 'pending') {
        try {
          await rm(this.process.resolveStoragePath(record.storageKey), { force: true });
        } catch (error) {
          this.logger.warn(
            `Retention could not delete file for ${record.backupUuid}: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        }
      }
      await this.prisma.databaseBackup.delete({ where: { id: record.id } });
      await this.prisma.databaseBackupOperation.create({
        data: {
          backupId: null,
          operationType: 'RETENTION_DELETE',
          status: 'SUCCESS',
          actorId: actorId,
          completedAt: new Date(),
          message: `Expired backup ${record.backupName} removed by retention policy`,
          details: {
            backupUuid: record.backupUuid,
            backupName: record.backupName,
            retentionClass: record.retentionClass,
            createdAt: record.createdAt.toISOString(),
          },
        },
      });
      await this.events.activity({
        actorId: actorId,
        eventType: 'BACKUP_DELETED',
        summary: `Retention removed expired backup ${record.backupName} (${record.backupUuid})`,
        metadata: {
          backupUuid: record.backupUuid,
          backupName: record.backupName,
          automatic: true,
        },
      });
      await this.events.audit(actorId, 'database_backup.retention.deleted', 'DatabaseBackup', null, {
        backupUuid: record.backupUuid,
        automatic: true,
      });
      deleted += 1;
    }
    await this.prisma.databaseBackupRetention.update({
      where: { id: 'default' },
      data: { lastRunAt: new Date() },
    });
    return { deleted };
  }

  // ---------------------------------------------------------------------------
  // Analytics and activities
  // ---------------------------------------------------------------------------

  async analytics() {
    const now = new Date();
    const start = new Date(now.getTime() - 13 * DAY_MS);
    start.setUTCHours(0, 0, 0, 0);
    const rows = await this.prisma.databaseBackup.findMany({
      where: { createdAt: { gte: start } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        createdAt: true,
        completedAt: true,
        status: true,
        fileSize: true,
        durationMs: true,
        scheduleId: true,
        isSafetyBackup: true,
        retentionClass: true,
        integrityStatus: true,
      },
    });
    const days: string[] = [];
    const keys: string[] = [];
    for (let index = 0; index < 14; index += 1) {
      const date = new Date(start.getTime() + index * DAY_MS);
      const key = date.toISOString().slice(0, 10);
      keys.push(key);
      days.push(
        new Intl.DateTimeFormat('en-US', {
          day: '2-digit',
          month: 'short',
          timeZone: 'UTC',
        }).format(date),
      );
    }
    const createdByDay = new Map<string, number>();
    const successByDay = new Map<string, number>();
    const failedByDay = new Map<string, number>();
    const durationByDay = new Map<string, number>();
    const durationSamples = new Map<string, number>();
    for (const row of rows) {
      const key = row.createdAt.toISOString().slice(0, 10);
      createdByDay.set(key, (createdByDay.get(key) ?? 0) + 1);
      if (row.status === 'SUCCESS') {
        successByDay.set(key, (successByDay.get(key) ?? 0) + 1);
        if (row.durationMs != null) {
          durationByDay.set(key, (durationByDay.get(key) ?? 0) + row.durationMs);
          durationSamples.set(key, (durationSamples.get(key) ?? 0) + 1);
        }
      } else if (row.status === 'FAILED') {
        failedByDay.set(key, (failedByDay.get(key) ?? 0) + 1);
      }
    }
    // Cumulative storage trend across all successful backups.
    const successAll = await this.prisma.databaseBackup.findMany({
      where: { status: 'SUCCESS' },
      select: { createdAt: true, fileSize: true },
      orderBy: { createdAt: 'asc' },
    });
    const storageTrend = keys.map((key) => {
      const cutoff = new Date(`${key}T23:59:59.999Z`);
      let total = 0;
      for (const item of successAll) {
        if (item.createdAt.getTime() <= cutoff.getTime()) {
          total += Number(item.fileSize);
        }
      }
      return total;
    });
    const durationTrend = keys.map((key) => {
      const count = durationSamples.get(key) ?? 0;
      if (!count) return 0;
      return Math.round(((durationByDay.get(key) ?? 0) / count / 1000) * 10) / 10;
    });
    const manual = rows.filter((row) => !row.scheduleId && !row.isSafetyBackup).length;
    const scheduled = rows.filter((row) => row.scheduleId && !row.isSafetyBackup).length;
    const safety = rows.filter((row) => row.isSafetyBackup).length;
    const verified = rows.filter((row) => row.integrityStatus === 'VERIFIED').length;
    const failedVerification = rows.filter((row) => row.integrityStatus === 'FAILED').length;

    return {
      range: { from: keys[0], to: keys[keys.length - 1] },
      dailyActivity: {
        labels: days,
        series: [
          { name: 'Backups created', data: keys.map((key) => createdByDay.get(key) ?? 0) },
          { name: 'Successful', data: keys.map((key) => successByDay.get(key) ?? 0) },
          { name: 'Failed', data: keys.map((key) => failedByDay.get(key) ?? 0) },
        ],
      },
      successVsFailed: {
        success: successAll.length,
        failed: await this.prisma.databaseBackup.count({ where: { status: 'FAILED' } }),
      },
      storageTrend: {
        labels: days,
        data: storageTrend,
      },
      durationTrend: {
        labels: days,
        data: durationTrend,
      },
      frequencyDistribution: [
        { label: 'Manual', value: manual },
        { label: 'Scheduled', value: scheduled },
        { label: 'Safety', value: safety },
      ],
      integrity: { verified, failed: failedVerification },
    };
  }

  async activities() {
    const rows = await this.prisma.databaseBackupActivity.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        actor: { select: { fullName: true } },
        backup: { select: { backupUuid: true, backupName: true } },
      },
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        eventType: row.eventType,
        summary: row.summary,
        metadata: row.metadata,
        createdAt: row.createdAt,
        actorName: row.actor?.fullName ?? 'System',
        backupUuid: row.backup?.backupUuid ?? null,
        backupName: row.backup?.backupName ?? null,
      })),
    };
  }

  permissions() {
    return BACKUP_PERMISSIONS;
  }
}
