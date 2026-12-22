export const APP_VERSION = '0.0.1';

export const BACKUP_PERMISSIONS = {
  view: 'database_backup.view',
  create: 'database_backup.create',
  download: 'database_backup.download',
  verify: 'database_backup.verify',
  delete: 'database_backup.delete',
  scheduleView: 'database_backup.schedule.view',
  scheduleCreate: 'database_backup.schedule.create',
  scheduleUpdate: 'database_backup.schedule.update',
  scheduleDelete: 'database_backup.schedule.delete',
  restoreView: 'database_backup.restore.view',
  restoreExecute: 'database_backup.restore.execute',
  storageView: 'database_backup.storage.view',
  retentionView: 'database_backup.retention.view',
  retentionUpdate: 'database_backup.retention.update',
} as const;

export const RESTORE_CONFIRMATION_PHRASE = 'RESTORE DATABASE';

export const ESSENTIAL_TABLES = [
  'organizations',
  'users',
  'roles',
  'permissions',
  'visits',
  'database_backups',
] as const;

export interface BackupActor {
  id: string;
  email: string;
  fullName: string;
}

export function serializeBackup<T extends Record<string, unknown>>(record: T) {
  const createdBy = record.createdBy as
    | { id: string; fullName: string; email: string }
    | null
    | undefined;
  const schedule = record.schedule as
    | { id: string; name: string; frequency: string }
    | null
    | undefined;
  const { createdBy: _createdBy, schedule: _schedule, ...rest } = record;
  return {
    ...rest,
    fileSize: Number(record.fileSize ?? 0),
    durationMs: record.durationMs == null ? null : Number(record.durationMs),
    createdBy: createdBy
      ? { id: createdBy.id, fullName: createdBy.fullName, email: createdBy.email }
      : null,
    schedule: schedule
      ? { id: schedule.id, name: schedule.name, frequency: schedule.frequency }
      : null,
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(
    units.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const value = bytes / 1024 ** exponent;
  return `${value >= 10 || exponent === 0 ? Math.round(value) : value.toFixed(1)} ${units[exponent]}`;
}
