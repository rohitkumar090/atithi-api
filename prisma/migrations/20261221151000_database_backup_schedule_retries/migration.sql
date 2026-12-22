ALTER TABLE "database_backup_schedules"
    ADD COLUMN "last_error" VARCHAR(500),
    ADD COLUMN "retry_count" INTEGER NOT NULL DEFAULT 0;
