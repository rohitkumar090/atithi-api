-- Database backup and restore management module.

CREATE TYPE "BackupType" AS ENUM ('FULL');
CREATE TYPE "BackupStatus" AS ENUM ('QUEUED', 'IN_PROGRESS', 'SUCCESS', 'FAILED', 'VERIFYING', 'RESTORING', 'CANCELLED');
CREATE TYPE "BackupIntegrityStatus" AS ENUM ('NOT_VERIFIED', 'IN_PROGRESS', 'VERIFIED', 'FAILED');
CREATE TYPE "BackupFrequency" AS ENUM ('HOURLY_6', 'HOURLY_12', 'DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM');
CREATE TYPE "BackupRetentionClass" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'SAFETY');
CREATE TYPE "BackupOperationType" AS ENUM ('BACKUP', 'VERIFY', 'RESTORE', 'DELETE', 'RETENTION_DELETE', 'DOWNLOAD');
CREATE TYPE "BackupOperationStatus" AS ENUM ('STARTED', 'SUCCESS', 'FAILED');

CREATE TABLE "database_backup_schedules" (
    "id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "frequency" "BackupFrequency" NOT NULL,
    "execution_time" VARCHAR(5) NOT NULL DEFAULT '02:00',
    "time_zone" VARCHAR(80) NOT NULL DEFAULT 'Asia/Kolkata',
    "backup_type" "BackupType" NOT NULL DEFAULT 'FULL',
    "storage_destination" VARCHAR(40) NOT NULL DEFAULT 'LOCAL',
    "retention_days" INTEGER NOT NULL DEFAULT 30,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMPTZ(6),
    "last_run_at" TIMESTAMPTZ(6),
    "last_status" VARCHAR(30),
    "last_backup_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "database_backup_schedules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "database_backups" (
    "id" UUID NOT NULL,
    "backup_uuid" VARCHAR(40) NOT NULL,
    "backup_name" VARCHAR(150) NOT NULL,
    "description" VARCHAR(1000),
    "backup_type" "BackupType" NOT NULL DEFAULT 'FULL',
    "retention_class" "BackupRetentionClass" NOT NULL DEFAULT 'DAILY',
    "database_engine" VARCHAR(40) NOT NULL DEFAULT 'PostgreSQL',
    "database_version" VARCHAR(120),
    "application_version" VARCHAR(40) NOT NULL,
    "storage_provider" VARCHAR(40) NOT NULL DEFAULT 'LOCAL',
    "storage_key" VARCHAR(500) NOT NULL,
    "file_size" BIGINT NOT NULL DEFAULT 0,
    "checksum" VARCHAR(64),
    "encrypted" BOOLEAN NOT NULL DEFAULT false,
    "encryption_metadata" JSONB,
    "status" "BackupStatus" NOT NULL DEFAULT 'QUEUED',
    "integrity_status" "BackupIntegrityStatus" NOT NULL DEFAULT 'NOT_VERIFIED',
    "integrity_checked_at" TIMESTAMPTZ(6),
    "integrity_note" VARCHAR(500),
    "failure_reason" VARCHAR(1000),
    "created_by_id" UUID,
    "schedule_id" UUID,
    "started_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "duration_ms" INTEGER,
    "is_safety_backup" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "database_backups_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "database_backup_operations" (
    "id" UUID NOT NULL,
    "backup_id" UUID,
    "operation_type" "BackupOperationType" NOT NULL,
    "status" "BackupOperationStatus" NOT NULL DEFAULT 'STARTED',
    "actor_id" UUID,
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),
    "duration_ms" INTEGER,
    "message" VARCHAR(1000),
    "details" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "database_backup_operations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "database_backup_activities" (
    "id" UUID NOT NULL,
    "actor_id" UUID,
    "backup_id" UUID,
    "schedule_id" UUID,
    "event_type" VARCHAR(60) NOT NULL,
    "summary" VARCHAR(500) NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "database_backup_activities_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "database_backup_retention" (
    "id" VARCHAR(20) NOT NULL DEFAULT 'default',
    "daily_days" INTEGER NOT NULL DEFAULT 7,
    "weekly_weeks" INTEGER NOT NULL DEFAULT 4,
    "monthly_months" INTEGER NOT NULL DEFAULT 12,
    "protect_latest_count" INTEGER NOT NULL DEFAULT 1,
    "auto_delete_enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_run_at" TIMESTAMPTZ(6),
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "database_backup_retention_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "database_backups_backup_uuid_key" ON "database_backups"("backup_uuid");
CREATE INDEX "database_backups_status_created_at_idx" ON "database_backups"("status", "created_at");
CREATE INDEX "database_backups_created_by_id_idx" ON "database_backups"("created_by_id");
CREATE INDEX "database_backups_schedule_id_idx" ON "database_backups"("schedule_id");
CREATE INDEX "database_backup_schedules_is_enabled_next_run_at_idx" ON "database_backup_schedules"("is_enabled", "next_run_at");
CREATE INDEX "database_backup_operations_backup_id_started_at_idx" ON "database_backup_operations"("backup_id", "started_at");
CREATE INDEX "database_backup_operations_operation_type_started_at_idx" ON "database_backup_operations"("operation_type", "started_at");
CREATE INDEX "database_backup_activities_created_at_idx" ON "database_backup_activities"("created_at");
CREATE INDEX "database_backup_activities_backup_id_created_at_idx" ON "database_backup_activities"("backup_id", "created_at");

ALTER TABLE "database_backup_schedules"
    ADD CONSTRAINT "database_backup_schedules_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "database_backups"
    ADD CONSTRAINT "database_backups_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "database_backups_schedule_id_fkey"
    FOREIGN KEY ("schedule_id") REFERENCES "database_backup_schedules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "database_backup_operations"
    ADD CONSTRAINT "database_backup_operations_backup_id_fkey"
    FOREIGN KEY ("backup_id") REFERENCES "database_backups"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "database_backup_operations_actor_id_fkey"
    FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "database_backup_activities"
    ADD CONSTRAINT "database_backup_activities_actor_id_fkey"
    FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "database_backup_activities_backup_id_fkey"
    FOREIGN KEY ("backup_id") REFERENCES "database_backups"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "database_backup_activities_schedule_id_fkey"
    FOREIGN KEY ("schedule_id") REFERENCES "database_backup_schedules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "database_backup_retention"
    ADD CONSTRAINT "database_backup_retention_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backup permissions. Access is granted to Super Admin only by default;
-- custom roles can be granted these permissions from Roles & Permissions.
INSERT INTO "permissions" ("id", "code", "name", "module") VALUES
    (gen_random_uuid(), 'database_backup.view', 'View database backups', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.create', 'Create database backups', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.download', 'Download database backups', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.verify', 'Verify database backup integrity', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.delete', 'Delete database backups', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.schedule.view', 'View backup schedules', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.schedule.create', 'Create backup schedules', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.schedule.update', 'Update backup schedules', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.schedule.delete', 'Delete backup schedules', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.restore.view', 'View restore options', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.restore.execute', 'Execute database restore', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.storage.view', 'View backup storage usage', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.retention.view', 'View backup retention policy', 'Database Backup'),
    (gen_random_uuid(), 'database_backup.retention.update', 'Update backup retention policy', 'Database Backup')
ON CONFLICT ("code") DO UPDATE SET "name" = EXCLUDED."name", "module" = EXCLUDED."module";

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE r."code" = 'SUPER_ADMIN' AND p."code" LIKE 'database\_backup.%'
ON CONFLICT DO NOTHING;

INSERT INTO "database_backup_retention" ("id", "updated_at")
VALUES ('default', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
