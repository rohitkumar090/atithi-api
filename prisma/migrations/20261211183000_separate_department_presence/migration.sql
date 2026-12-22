ALTER TABLE "visit_sessions"
    ADD COLUMN "department_exited_at" TIMESTAMPTZ(6);

UPDATE "visit_sessions"
SET "department_exited_at" = COALESCE("completed_at", "arrived_at")
WHERE "status" IN ('COMPLETED', 'CANCELLED');

DROP INDEX IF EXISTS "visit_sessions_one_open_per_visit_department_idx";

CREATE UNIQUE INDEX "visit_sessions_one_open_per_visit_department_idx"
    ON "visit_sessions"("visit_id", "department_id")
    WHERE "department_exited_at" IS NULL;

CREATE INDEX "visit_sessions_department_id_department_exited_at_arrived_at_idx"
    ON "visit_sessions"("department_id", "department_exited_at", "arrived_at");
