import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackupStatus, DatabaseBackup } from '@prisma/client';
import { execFile } from 'node:child_process';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  readdirSync,
} from 'node:fs';
import {
  appendFile,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { AuthenticatedUser } from '../../common/auth.types.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { BackupEventsService } from './backup-events.service.js';
import {
  APP_VERSION,
  ESSENTIAL_TABLES,
  formatBytes,
  serializeBackup,
} from './backup.types.js';

const execFileAsync = promisify(execFile);
const ENCRYPTION_MAGIC = Buffer.from('ATITHIBK1');
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

type BackupWithRelations = DatabaseBackup & {
  createdBy?: { id: string; fullName: string; email: string } | null;
};

@Injectable()
export class BackupProcessService {
  private readonly logger = new Logger(BackupProcessService.name);
  private restoreActive = false;
  private readonly pgBinPromises = new Map<'pg_dump' | 'pg_restore', Promise<string>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly events: BackupEventsService,
  ) {}

  // ---------------------------------------------------------------------------
  // Storage and encryption helpers
  // ---------------------------------------------------------------------------

  storageRoot(): string {
    const configured = this.config.get<string>('BACKUP_STORAGE_DIR')?.trim();
    return configured
      ? resolve(configured)
      : resolve(process.cwd(), 'storage', 'backups');
  }

  private tempDir(): string {
    return join(this.storageRoot(), '.tmp');
  }

  async ensureStorage(): Promise<void> {
    await mkdir(this.storageRoot(), { recursive: true });
    await mkdir(this.tempDir(), { recursive: true });
  }

  resolveStoragePath(storageKey: string): string {
    if (!storageKey || storageKey.includes('\0') || storageKey.includes('..')) {
      throw new Error('Invalid backup storage reference');
    }
    const root = this.storageRoot();
    const absolute = resolve(root, storageKey);
    if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) {
      throw new Error('Backup storage path is outside the private storage area');
    }
    return absolute;
  }

  encryptionAvailable(): boolean {
    return this.encryptionKey() !== null;
  }

  private encryptionKey(): Buffer | null {
    const hex = this.config.get<string>('BACKUP_ENCRYPTION_KEY')?.trim();
    if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) return null;
    return Buffer.from(hex, 'hex');
  }

  private async encryptFile(
    source: string,
    destination: string,
    key: Buffer,
  ): Promise<void> {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    await writeFile(destination, Buffer.concat([ENCRYPTION_MAGIC, iv]));
    await pipeline(
      createReadStream(source),
      cipher,
      createWriteStream(destination, { flags: 'a' }),
    );
    await appendFile(destination, cipher.getAuthTag());
  }

  private async decryptFileTo(
    source: string,
    destination: string,
  ): Promise<void> {
    const key = this.encryptionKey();
    if (!key) throw new Error('Backup encryption key is not available');
    const info = await stat(source);
    if (info.size < ENCRYPTION_MAGIC.length + IV_LENGTH + AUTH_TAG_LENGTH) {
      throw new Error('Encrypted backup file is truncated');
    }
    const handle = await open(source, 'r');
    try {
      const header = Buffer.alloc(ENCRYPTION_MAGIC.length + IV_LENGTH);
      await handle.read(header, 0, header.length, 0);
      if (!header.subarray(0, ENCRYPTION_MAGIC.length).equals(ENCRYPTION_MAGIC)) {
        throw new Error('Backup file is not in the expected encrypted format');
      }
      const iv = header.subarray(ENCRYPTION_MAGIC.length);
      const tag = Buffer.alloc(AUTH_TAG_LENGTH);
      await handle.read(tag, 0, AUTH_TAG_LENGTH, info.size - AUTH_TAG_LENGTH);
      const cipherEnd = info.size - AUTH_TAG_LENGTH - 1;
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      if (cipherEnd < ENCRYPTION_MAGIC.length + IV_LENGTH) {
        await writeFile(destination, Buffer.alloc(0));
        return;
      }
      await pipeline(
        createReadStream(source, {
          start: ENCRYPTION_MAGIC.length + IV_LENGTH,
          end: cipherEnd,
        }),
        decipher,
        createWriteStream(destination),
      );
    } finally {
      await handle.close();
    }
  }

  async hashFile(path: string): Promise<{ size: number; sha256: string }> {
    const hash = createHash('sha256');
    await pipeline(createReadStream(path), hash);
    const info = await stat(path);
    return { size: info.size, sha256: hash.digest('hex') };
  }

  // ---------------------------------------------------------------------------
  // PostgreSQL tooling
  // ---------------------------------------------------------------------------

  private pgExecutable(name: 'pg_dump' | 'pg_restore'): Promise<string> {
    const cached = this.pgBinPromises.get(name);
    if (cached) return cached;
    const pending = this.resolvePgBin(name).catch((error) => {
      this.pgBinPromises.delete(name);
      throw error;
    });
    this.pgBinPromises.set(name, pending);
    return pending;
  }

  private async resolvePgBin(name: 'pg_dump' | 'pg_restore'): Promise<string> {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const candidates: string[] = [];
    const configured = this.config.get<string>('PG_BIN_DIR')?.trim();
    if (configured) candidates.push(configured);

    const scan = (parent: string, child: string) => {
      try {
        for (const entry of readdirSync(parent).sort().reverse()) {
          candidates.push(join(parent, entry, child));
        }
      } catch {
        // Directory not present on this platform.
      }
    };
    if (process.platform === 'win32') {
      scan('C:/Program Files/PostgreSQL', 'bin');
      scan('C:/Program Files (x86)/PostgreSQL', 'bin');
    } else {
      scan('/usr/lib/postgresql', 'bin');
    }
    candidates.push(
      '/usr/bin',
      '/usr/local/bin',
      '/opt/homebrew/bin',
      '/opt/local/bin',
    );

    for (const dir of candidates) {
      const full = join(dir, `${name}${ext}`);
      if (existsSync(full)) {
        try {
          await execFileAsync(full, ['--version'], {
            timeout: 10_000,
            windowsHide: true,
          });
          return full;
        } catch {
          // Keep looking for a working binary.
        }
      }
    }

    // Last resort: rely on PATH.
    try {
      await execFileAsync(name, ['--version'], {
        timeout: 10_000,
        windowsHide: true,
      });
      return name;
    } catch {
      throw new Error(
        'PostgreSQL backup tools (pg_dump and pg_restore) were not found. Install PostgreSQL client tools or set PG_BIN_DIR to the PostgreSQL bin folder.',
      );
    }
  }

  async ensureTools(): Promise<void> {
    await this.pgExecutable('pg_dump');
    await this.pgExecutable('pg_restore');
  }

  private databaseConnection() {
    const databaseUrl = this.config.getOrThrow<string>('DATABASE_URL');
    let parsed: URL;
    try {
      parsed = new URL(databaseUrl);
    } catch {
      throw new Error('Database connection configuration is invalid');
    }
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
      throw new Error('Only PostgreSQL is supported for database backups');
    }
    const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
    if (!databaseName) throw new Error('Database name is missing');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PGHOST: parsed.hostname,
      PGPORT: parsed.port || '5432',
      PGUSER: decodeURIComponent(parsed.username),
      PGPASSWORD: decodeURIComponent(parsed.password),
      PGDATABASE: databaseName,
    };
    const sslmode = parsed.searchParams.get('sslmode');
    if (sslmode) env.PGSSLMODE = sslmode;
    return { env, databaseName };
  }

  sanitizeError(error: unknown): string {
    let message =
      error instanceof Error ? error.message : 'Unknown backup operation error';
    try {
      const databaseUrl = this.config.get<string>('DATABASE_URL') ?? '';
      const parsed = new URL(databaseUrl);
      const password = decodeURIComponent(parsed.password);
      if (password && password.length >= 4) {
        message = message.split(password).join('***');
      }
      message = message.split(databaseUrl).join('[database]');
    } catch {
      // Ignore URL parsing problems while sanitising.
    }
    message = message
      .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[database]')
      .replace(/password\s*=\s*\S+/gi, 'password=***')
      .replace(/\s+/g, ' ')
      .trim();
    if (message.length > 900) message = `${message.slice(0, 900)}…`;
    return message || 'Backup operation failed';
  }

  private async runTool(
    name: 'pg_dump' | 'pg_restore',
    args: string[],
  ): Promise<{ stdout: string; stderr: string }> {
    const executable = await this.pgExecutable(name);
    const { env } = this.databaseConnection();
    const timeout = Number(
      this.config.get<string>('BACKUP_COMMAND_TIMEOUT_MS') ?? 30 * 60 * 1000,
    );
    try {
      const result = await execFileAsync(executable, args, {
        env,
        timeout: Math.max(60_000, timeout),
        maxBuffer: 20 * 1024 * 1024,
        windowsHide: true,
      });
      return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
    } catch (error) {
      const candidate = error as { stderr?: string; message?: string };
      const detail =
        (candidate.stderr && String(candidate.stderr).trim()) ||
        candidate.message ||
        `${name} failed`;
      throw new Error(this.sanitizeError(new Error(detail)));
    }
  }

  // ---------------------------------------------------------------------------
  // Backup execution
  // ---------------------------------------------------------------------------

  async runBackup(
    backupId: string,
    actor?: AuthenticatedUser | null,
  ): Promise<BackupWithRelations | null> {
    const startedAt = new Date();
    const claimed = await this.prisma.databaseBackup.updateMany({
      where: { id: backupId, status: 'QUEUED' },
      data: { status: 'IN_PROGRESS', startedAt },
    });
    if (claimed.count !== 1) return null;

    const backup = await this.prisma.databaseBackup.findUnique({
      where: { id: backupId },
    });
    if (!backup) return null;

    const operation = await this.prisma.databaseBackupOperation.create({
      data: {
        backupId,
        operationType: 'BACKUP',
        status: 'STARTED',
        actorId: actor?.id ?? backup.createdById ?? null,
        startedAt,
      },
    });

    const tempDump = join(this.tempDir(), `${backup.id}.dump`);
    let finalPath = '';
    try {
      await this.ensureStorage();
      await this.ensureTools();
      const { databaseName } = this.databaseConnection();

      const versionRows = await this.prisma.$queryRaw<
        Array<{ version: string }>
      >`SELECT version() AS version`;
      const databaseVersion = versionRows[0]?.version?.slice(0, 120) ?? null;

      await this.runTool('pg_dump', [
        '--format=custom',
        '--no-owner',
        '--no-privileges',
        '--compress=6',
        `--file=${tempDump}`,
        `--dbname=${databaseName}`,
      ]);

      const dumpInfo = await stat(tempDump);
      if (dumpInfo.size <= 0) throw new Error('Database dump file is empty');
      const tempHash = await this.hashFile(tempDump);

      const keyDir = `database-backups/${backup.backupUuid}`;
      const extension = backup.encrypted ? 'dump.enc' : 'dump';
      const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
      const storageKey = `${keyDir}/${backup.backupUuid}-${stamp}.${extension}`;
      finalPath = this.resolveStoragePath(storageKey);
      await mkdir(dirname(finalPath), { recursive: true });

      if (backup.encrypted) {
        const key = this.encryptionKey();
        if (!key) throw new Error('Backup encryption key is not available');
        await this.encryptFile(tempDump, finalPath, key);
        await rm(tempDump, { force: true });
      } else {
        await rename(tempDump, finalPath);
      }

      const finalStat = await stat(finalPath);
      const finalHash = backup.encrypted
        ? await (async () => {
            // Checksum covers the encrypted file as stored.
            const hash = createHash('sha256');
            await pipeline(createReadStream(finalPath), hash);
            return hash.digest('hex');
          })()
        : tempHash.sha256;

      const completedAt = new Date();
      const durationMs = completedAt.getTime() - startedAt.getTime();

      const updated = await this.prisma.databaseBackup.update({
        where: { id: backupId },
        data: {
          status: 'SUCCESS',
          storageKey,
          fileSize: BigInt(finalStat.size),
          checksum: finalHash,
          databaseVersion,
          applicationVersion: APP_VERSION,
          completedAt,
          durationMs,
          failureReason: null,
        },
        include: {
          createdBy: { select: { id: true, fullName: true, email: true } },
        },
      });

      await this.prisma.databaseBackupOperation.update({
        where: { id: operation.id },
        data: {
          status: 'SUCCESS',
          completedAt,
          durationMs,
          message: `Backup file created (${formatBytes(finalStat.size)})`,
          details: {
            storageKey,
            encrypted: backup.encrypted,
            fileSize: finalStat.size,
          },
        },
      });
      await this.events.activity({
        actorId: actor?.id ?? backup.createdById ?? null,
        backupId,
        eventType: 'BACKUP_CREATED',
        summary: `${backup.backupName} created (${formatBytes(finalStat.size)})`,
        metadata: { backupUuid: backup.backupUuid, scheduled: Boolean(backup.scheduleId) },
      });
      await this.events.audit(
        actor?.id ?? backup.createdById ?? null,
        'database_backup.created',
        'DatabaseBackup',
        backupId,
        { backupUuid: backup.backupUuid, backupName: backup.backupName, fileSize: finalStat.size },
      );
      await this.events.notify(actor ?? null, {
        title: 'Database backup completed',
        message: `${backup.backupName} (${backup.backupUuid}) completed successfully. Size: ${formatBytes(finalStat.size)}.`,
        entityId: backupId,
        category: 'backup.success',
      });
      return updated;
    } catch (error) {
      const failureReason = this.sanitizeError(error);
      await rm(tempDump, { force: true }).catch(() => undefined);
      if (finalPath) {
        await rm(finalPath, { force: true }).catch(() => undefined);
      }
      const completedAt = new Date();
      const durationMs = completedAt.getTime() - startedAt.getTime();
      this.logger.error(
        `Database backup ${backup.backupUuid} failed: ${failureReason}`,
      );
      const updated = await this.prisma.databaseBackup
        .update({
          where: { id: backupId },
          data: {
            status: 'FAILED',
            completedAt,
            durationMs,
            failureReason,
          },
          include: {
            createdBy: { select: { id: true, fullName: true, email: true } },
          },
        })
        .catch(() => null);
      await this.prisma.databaseBackupOperation
        .update({
          where: { id: operation.id },
          data: { status: 'FAILED', completedAt, durationMs, message: failureReason },
        })
        .catch(() => undefined);
      await this.events.activity({
        actorId: actor?.id ?? backup.createdById ?? null,
        backupId,
        eventType: 'BACKUP_FAILED',
        summary: `${backup.backupName} failed: ${failureReason}`,
        metadata: { backupUuid: backup.backupUuid },
      });
      await this.events.audit(
        actor?.id ?? backup.createdById ?? null,
        'database_backup.failed',
        'DatabaseBackup',
        backupId,
        { backupUuid: backup.backupUuid, failureReason },
      );
      await this.events.notify(actor ?? null, {
        title: 'Database backup failed',
        message: `${backup.backupName} (${backup.backupUuid}) failed: ${failureReason}`,
        entityId: backupId,
        category: 'backup.failed',
      });
      return updated;
    } finally {
      await rm(tempDump, { force: true }).catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------------------
  // Integrity verification
  // ---------------------------------------------------------------------------

  private async archiveTableNames(filePath: string): Promise<string[]> {
    const { stdout } = await this.runTool('pg_restore', ['--list', filePath]);
    const names: string[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.match(/\bTABLE\s+(\w+)\s+(\w+)\s+\w+\s*$/);
      if (match) names.push(match[2]);
      const dataMatch = line.match(/\bTABLE DATA\s+(\w+)\s+(\w+)\s+\w+\s*$/);
      if (dataMatch && !names.includes(dataMatch[2])) names.push(dataMatch[2]);
    }
    return names;
  }

  private async prepareArchive(filePath: string, encrypted: boolean): Promise<{
    archivePath: string;
    cleanup: () => Promise<void>;
  }> {
    if (!encrypted) {
      return { archivePath: filePath, cleanup: async () => undefined };
    }
    const decrypted = join(
      this.tempDir(),
      `decrypt-${randomBytes(8).toString('hex')}.dump`,
    );
    await this.decryptFileTo(filePath, decrypted);
    return {
      archivePath: decrypted,
      cleanup: async () => {
        await rm(decrypted, { force: true }).catch(() => undefined);
      },
    };
  }

  private async verifyStoredBackup(
    backup: DatabaseBackup,
  ): Promise<{ size: number; sha256: string; tables: string[] }> {
    const filePath = this.resolveStoragePath(backup.storageKey);
    let info;
    try {
      info = await stat(filePath);
    } catch {
      throw new Error('Backup file is missing from storage');
    }
    if (info.size <= 0) throw new Error('Backup file is empty');
    if (backup.fileSize > 0n && info.size !== Number(backup.fileSize)) {
      throw new Error('Backup file size does not match the recorded metadata');
    }
    const hash = await this.hashFile(filePath);
    if (!backup.checksum) throw new Error('Backup record has no checksum');
    if (hash.sha256 !== backup.checksum) {
      throw new Error('SHA-256 checksum does not match the recorded value');
    }
    await this.ensureTools();
    const prepared = await this.prepareArchive(filePath, backup.encrypted);
    try {
      const tables = await this.archiveTableNames(prepared.archivePath);
      if (!tables.includes('users') || !tables.includes('organizations')) {
        throw new Error('Backup archive does not contain the expected application tables');
      }
      return { size: info.size, sha256: hash.sha256, tables };
    } finally {
      await prepared.cleanup();
    }
  }

  async verifyBackup(
    backupId: string,
    actor: AuthenticatedUser,
  ): Promise<ReturnType<typeof serializeBackup>> {
    const backup = await this.prisma.databaseBackup.findUnique({
      where: { id: backupId },
    });
    if (!backup) throw new Error('Backup not found');
    if (
      ['QUEUED', 'IN_PROGRESS', 'RESTORING', 'VERIFYING'].includes(backup.status)
    ) {
      throw new Error('This backup is busy with another operation');
    }
    const startedAt = new Date();
    await this.prisma.databaseBackup.update({
      where: { id: backupId },
      data: { integrityStatus: 'IN_PROGRESS' },
    });
    const operation = await this.prisma.databaseBackupOperation.create({
      data: {
        backupId,
        operationType: 'VERIFY',
        status: 'STARTED',
        actorId: actor.id,
        startedAt,
      },
    });
    try {
      const result = await this.verifyStoredBackup(backup);
      const completedAt = new Date();
      const note =
        'File checksum, size and archive structure verified. This does not test a full restore.';
      const updated = await this.prisma.databaseBackup.update({
        where: { id: backupId },
        data: {
          integrityStatus: 'VERIFIED',
          integrityCheckedAt: completedAt,
          integrityNote: note,
        },
        include: {
          createdBy: { select: { id: true, fullName: true, email: true } },
        },
      });
      await this.prisma.databaseBackupOperation.update({
        where: { id: operation.id },
        data: {
          status: 'SUCCESS',
          completedAt,
          durationMs: completedAt.getTime() - startedAt.getTime(),
          message: 'Backup integrity verified',
          details: {
            fileSize: result.size,
            tableCount: result.tables.length,
            restoreTested: false,
          },
        },
      });
      await this.events.activity({
        actorId: actor.id,
        backupId,
        eventType: 'BACKUP_VERIFIED',
        summary: `${backup.backupName} integrity verified`,
        metadata: { backupUuid: backup.backupUuid, tables: result.tables.length },
      });
      await this.events.audit(actor.id, 'database_backup.verified', 'DatabaseBackup', backupId, {
        backupUuid: backup.backupUuid,
      });
      return serializeBackup(updated);
    } catch (error) {
      const reason = this.sanitizeError(error);
      const completedAt = new Date();
      const updated = await this.prisma.databaseBackup.update({
        where: { id: backupId },
        data: {
          integrityStatus: 'FAILED',
          integrityCheckedAt: completedAt,
          integrityNote: reason.slice(0, 500),
        },
        include: {
          createdBy: { select: { id: true, fullName: true, email: true } },
        },
      });
      await this.prisma.databaseBackupOperation.update({
        where: { id: operation.id },
        data: {
          status: 'FAILED',
          completedAt,
          durationMs: completedAt.getTime() - startedAt.getTime(),
          message: reason,
        },
      });
      await this.events.activity({
        actorId: actor.id,
        backupId,
        eventType: 'BACKUP_VERIFY_FAILED',
        summary: `${backup.backupName} verification failed`,
        metadata: { backupUuid: backup.backupUuid, reason },
      });
      return serializeBackup(updated);
    }
  }

  // ---------------------------------------------------------------------------
  // Restore
  // ---------------------------------------------------------------------------

  isRestoreActive(): boolean {
    return this.restoreActive;
  }

  acquireRestoreLock(): boolean {
    if (this.restoreActive) return false;
    this.restoreActive = true;
    return true;
  }

  releaseRestoreLock(): void {
    this.restoreActive = false;
  }

  private async persistBackupRecord(
    record: DatabaseBackup,
    statusOverride?: BackupStatus,
  ): Promise<void> {
    const status = statusOverride ?? record.status;
    const data = {
      backupUuid: record.backupUuid,
      backupName: record.backupName,
      description: record.description,
      backupType: record.backupType,
      retentionClass: record.retentionClass,
      databaseEngine: record.databaseEngine,
      databaseVersion: record.databaseVersion,
      applicationVersion: record.applicationVersion,
      storageProvider: record.storageProvider,
      storageKey: record.storageKey,
      fileSize: record.fileSize,
      checksum: record.checksum,
      encrypted: record.encrypted,
      status,
      integrityStatus: record.integrityStatus,
      integrityCheckedAt: record.integrityCheckedAt,
      integrityNote: record.integrityNote,
      failureReason: record.failureReason,
      createdById: record.createdById,
      scheduleId: record.scheduleId,
      startedAt: record.startedAt,
      completedAt: record.completedAt,
      durationMs: record.durationMs,
      isSafetyBackup: record.isSafetyBackup,
    };
    try {
      await this.prisma.databaseBackup.upsert({
        where: { id: record.id },
        create: {
          id: record.id,
          ...data,
          ...(record.encryptionMetadata != null
            ? { encryptionMetadata: record.encryptionMetadata as object }
            : {}),
          createdAt: record.createdAt,
        },
        update: {
          ...data,
          ...(record.encryptionMetadata != null
            ? { encryptionMetadata: record.encryptionMetadata as object }
            : {}),
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not persist backup record after restore: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  async runRestore(
    backupId: string,
    actor: AuthenticatedUser,
  ): Promise<void> {
    const startedAt = new Date();
    const { env, databaseName } = this.databaseConnection();
    let decryptedCleanup: (() => Promise<void>) | null = null;
    let backup: DatabaseBackup | null = null;
    let safetyRecord: DatabaseBackup | null = null;
    let backupSnapshot: DatabaseBackup[] = [];
    let operationSnapshot: Awaited<
      ReturnType<typeof this.prisma.databaseBackupOperation.findMany>
    > = [];
    let activitySnapshot: Awaited<
      ReturnType<typeof this.prisma.databaseBackupActivity.findMany>
    > = [];
    try {
      backup = await this.prisma.databaseBackup.findUnique({
        where: { id: backupId },
      });
      if (!backup) throw new Error('Backup not found');
      await this.ensureStorage();
      await this.ensureTools();

      // 1. File, checksum, metadata and archive validation.
      const verified = await this.verifyStoredBackup(backup);

      // 2. Compatibility check.
      if (backup.databaseEngine !== 'PostgreSQL') {
        throw new Error('Backup was taken from an unsupported database engine');
      }
      const versionRows = await this.prisma.$queryRaw<
        Array<{ server_version: string }>
      >`SELECT current_setting('server_version') AS server_version`;
      const serverVersion = versionRows[0]?.server_version ?? '';
      if (backup.databaseVersion) {
        const backupMajor = backup.databaseVersion.match(/PostgreSQL\s+(\d+)/i)?.[1];
        const serverMajor = serverVersion.split('.')[0];
        if (backupMajor && serverMajor && backupMajor !== serverMajor) {
          throw new Error(
            `Backup was created with PostgreSQL ${backupMajor}, but the server runs ${serverMajor}`,
          );
        }
      }

      // 3. Required free space check.
      try {
        const disk = await statfs(this.storageRoot());
        const freeBytes = Number(disk.bavail) * Number(disk.bsize);
        const required = verified.size * 2 + 100 * 1024 * 1024;
        if (Number.isFinite(freeBytes) && freeBytes < required) {
          throw new Error('Not enough free disk space to perform the restore');
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes('free disk space')) {
          throw error;
        }
      }

      // 4. Mandatory safety backup of the current database.
      const safetyUuid = this.newBackupUuid();
      safetyRecord = await this.prisma.databaseBackup.create({
        data: {
          backupUuid: safetyUuid,
          backupName: `Safety backup before restore of ${backup.backupUuid}`,
          description: `Automatic safety backup created before restoring ${backup.backupName}.`,
          backupType: 'FULL',
          retentionClass: 'SAFETY',
          databaseEngine: 'PostgreSQL',
          databaseVersion: backup.databaseVersion,
          applicationVersion: APP_VERSION,
          storageProvider: 'LOCAL',
          storageKey: 'pending',
          encrypted: this.encryptionAvailable(),
          status: 'QUEUED',
          integrityStatus: 'NOT_VERIFIED',
          createdById: actor.id,
          isSafetyBackup: true,
        },
      });
      const safetyResult = await this.runBackup(safetyRecord.id, actor);
      if (!safetyResult || safetyResult.status !== 'SUCCESS') {
        throw new Error(
          `Safety backup failed: ${safetyResult?.failureReason ?? 'unknown error'}. Restore was not started.`,
        );
      }
      safetyRecord = safetyResult;

      // Keep the module's own history intact across the restore, because the
      // restored database predates some of these backup records.
      backupSnapshot = await this.prisma.databaseBackup.findMany();
      operationSnapshot = await this.prisma.databaseBackupOperation.findMany({
        orderBy: { startedAt: 'desc' },
        take: 1000,
      });
      activitySnapshot = await this.prisma.databaseBackupActivity.findMany({
        orderBy: { createdAt: 'desc' },
        take: 1000,
      });

      // 5. Prepare the archive for pg_restore.
      const filePath = this.resolveStoragePath(backup.storageKey);
      const prepared = await this.prepareArchive(filePath, backup.encrypted);
      decryptedCleanup = prepared.cleanup;

      // 6. Close other database sessions so the restore can replace tables.
      try {
        await this.prisma.$queryRaw`SELECT pg_terminate_backend(pid)
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND usename = current_user`;
      } catch (error) {
        this.logger.warn(
          `Could not close other database sessions: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }

      // 7. Run pg_restore in a single transaction.
      await this.runTool('pg_restore', [
        '--clean',
        '--if-exists',
        '--no-owner',
        '--no-privileges',
        '--single-transaction',
        '--exit-on-error',
        `--dbname=${databaseName}`,
        prepared.archivePath,
      ]);

      // 8. Post-restore verification: connectivity and essential tables.
      let connected = false;
      let lastProbeError: unknown = null;
      for (let attempt = 0; attempt < 10 && !connected; attempt += 1) {
        try {
          await this.prisma.$queryRaw`SELECT 1`;
          connected = true;
        } catch (error) {
          lastProbeError = error;
          await new Promise((resolvePromise) =>
            setTimeout(resolvePromise, 500),
          );
        }
      }
      if (!connected) {
        throw new Error(
          `Post-restore verification failed: database is not reachable (${this.sanitizeError(lastProbeError)})`,
        );
      }
      const tableRows = await this.prisma.$queryRaw<Array<{ table_name: string }>>`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public'
      `;
      const present = new Set(tableRows.map((row) => row.table_name));
      const missing = ESSENTIAL_TABLES.filter((name) => !present.has(name));
      if (missing.length > 0) {
        throw new Error(
          `Post-restore verification failed: missing tables (${missing.join(', ')})`,
        );
      }

      const completedAt = new Date();
      const durationMs = completedAt.getTime() - startedAt.getTime();

      // The restore replaced the database, so re-persist the module's own
      // tracking records (all backups, recent operations and activities).
      for (const record of backupSnapshot) {
        await this.persistBackupRecord(
          record,
          record.id === backup.id ? 'SUCCESS' : record.status,
        );
      }
      const safetyId = safetyRecord?.id;
      if (safetyId && !backupSnapshot.some((item) => item.id === safetyId)) {
        await this.persistBackupRecord(safetyRecord as DatabaseBackup, 'SUCCESS');
      }
      for (const operation of operationSnapshot) {
        const { id, ...rest } = operation;
        await this.prisma.databaseBackupOperation
          .upsert({
            where: { id },
            create: {
              id,
              ...rest,
              details:
                operation.details === null
                  ? undefined
                  : (operation.details as object),
            },
            update: {},
          })
          .catch(() => undefined);
      }
      for (const activity of activitySnapshot) {
        const { id, ...rest } = activity;
        await this.prisma.databaseBackupActivity
          .upsert({
            where: { id },
            create: {
              id,
              ...rest,
              metadata:
                activity.metadata === null
                  ? undefined
                  : (activity.metadata as object),
            },
            update: {},
          })
          .catch(() => undefined);
      }
      await this.prisma.databaseBackupOperation.create({
        data: {
          backupId: backup.id,
          operationType: 'RESTORE',
          status: 'SUCCESS',
          actorId: actor.id,
          startedAt,
          completedAt,
          durationMs,
          message: 'Database restore completed and verified',
          details: {
            backupUuid: backup.backupUuid,
            safetyBackupId: safetyRecord?.id ?? null,
            safetyBackupUuid: safetyRecord?.backupUuid ?? null,
            verifiedTables: ESSENTIAL_TABLES.length,
          },
        },
      });
      await this.events.activity({
        actorId: actor.id,
        backupId: backup.id,
        eventType: 'DATABASE_RESTORED',
        summary: `Database restored from ${backup.backupName} (${backup.backupUuid}) and verified`,
        metadata: {
          backupUuid: backup.backupUuid,
          safetyBackupUuid: safetyRecord?.backupUuid ?? null,
          durationMs,
        },
      });
      await this.events.audit(actor.id, 'database_backup.restored', 'DatabaseBackup', backup.id, {
        backupUuid: backup.backupUuid,
        safetyBackupUuid: safetyRecord?.backupUuid ?? null,
        durationMs,
      });
      await this.events.notify(actor, {
        title: 'Database restore completed',
        message: `Database restored from ${backup.backupName} (${backup.backupUuid}). Safety backup: ${safetyRecord?.backupUuid ?? 'not available'}.`,
        entityId: backup.id,
        category: 'backup.restore.success',
      });
    } catch (error) {
      const reason = this.sanitizeError(error);
      const completedAt = new Date();
      const durationMs = completedAt.getTime() - startedAt.getTime();
      this.logger.error(
        `Database restore from ${backup?.backupUuid ?? backupId} failed: ${reason}`,
      );
      if (backup) await this.persistBackupRecord(backup, 'SUCCESS');
      if (safetyRecord) await this.persistBackupRecord(safetyRecord, 'SUCCESS');
      await this.prisma.databaseBackupOperation
        .create({
          data: {
            backupId: backup?.id ?? null,
            operationType: 'RESTORE',
            status: 'FAILED',
            actorId: actor.id,
            startedAt,
            completedAt,
            durationMs,
            message: reason,
            details: {
              backupUuid: backup?.backupUuid ?? null,
              safetyBackupUuid: safetyRecord?.backupUuid ?? null,
            },
          },
        })
        .catch(() => undefined);
      await this.events.activity({
        actorId: actor.id,
        backupId: backup?.id ?? null,
        eventType: 'RESTORE_FAILED',
        summary: `Restore failed: ${reason}`,
        metadata: {
          backupUuid: backup?.backupUuid ?? null,
          safetyBackupUuid: safetyRecord?.backupUuid ?? null,
        },
      });
      await this.events.audit(actor.id, 'database_backup.restore_failed', 'DatabaseBackup', backup?.id ?? null, {
        backupUuid: backup?.backupUuid ?? null,
        reason,
      });
      await this.events.notify(actor, {
        title: 'Database restore failed',
        message: `Restore from ${backup?.backupName ?? 'backup'} (${backup?.backupUuid ?? backupId}) failed: ${reason}`,
        entityId: backup?.id ?? null,
        category: 'backup.restore.failed',
      });
    } finally {
      if (decryptedCleanup) await decryptedCleanup().catch(() => undefined);
      this.releaseRestoreLock();
    }
  }

  newBackupUuid(): string {
    const now = new Date();
    const stamp = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('');
    return `BK-${stamp}-${randomBytes(3).toString('hex').toUpperCase()}`;
  }

  /** Opens a decrypted stream for secure downloads. */
  async openDownloadStream(
    backup: DatabaseBackup,
  ): Promise<{ stream: Readable; fileName: string; size: number }> {
    const filePath = this.resolveStoragePath(backup.storageKey);
    const info = await stat(filePath);
    const baseName = `${backup.backupUuid}-${basename(backup.backupName).replace(/[^\w.-]+/g, '_')}.dump`;
    if (!backup.encrypted) {
      return {
        stream: createReadStream(filePath),
        fileName: baseName,
        size: info.size,
      };
    }
    // Decrypt into a private temp file to keep the download streaming-safe.
    const decrypted = join(
      this.tempDir(),
      `download-${randomBytes(8).toString('hex')}.dump`,
    );
    await mkdir(this.tempDir(), { recursive: true });
    await this.decryptFileTo(filePath, decrypted);
    const decryptedInfo = await stat(decrypted);
    const stream = createReadStream(decrypted);
    stream.on('close', () => {
      void rm(decrypted, { force: true }).catch(() => undefined);
    });
    return { stream, fileName: baseName, size: decryptedInfo.size };
  }

  async readPackageFile(relative: string): Promise<string> {
    return readFile(resolve(process.cwd(), relative), 'utf8');
  }
}
