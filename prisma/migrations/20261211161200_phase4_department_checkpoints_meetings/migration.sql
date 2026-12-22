CREATE TYPE "VisitSessionStatus" AS ENUM (
    'ARRIVED',
    'IN_PROGRESS',
    'COMPLETED',
    'CANCELLED'
);

CREATE TABLE "visit_sessions" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "sequence_no" INTEGER NOT NULL,
    "department_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "host_user_id" UUID NOT NULL,
    "planned_start_at" TIMESTAMPTZ(6) NOT NULL,
    "planned_end_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "VisitSessionStatus" NOT NULL DEFAULT 'ARRIVED',
    "arrived_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "started_by_user_id" UUID,
    "completed_at" TIMESTAMPTZ(6),
    "completed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "visit_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "visit_sessions_visit_id_sequence_no_key"
    ON "visit_sessions"("visit_id", "sequence_no");

CREATE INDEX "visit_sessions_host_user_id_status_planned_start_at_idx"
    ON "visit_sessions"("host_user_id", "status", "planned_start_at");

CREATE INDEX "visit_sessions_department_id_status_planned_start_at_idx"
    ON "visit_sessions"("department_id", "status", "planned_start_at");

CREATE INDEX "visit_sessions_location_id_status_arrived_at_idx"
    ON "visit_sessions"("location_id", "status", "arrived_at");

CREATE UNIQUE INDEX "visit_sessions_one_open_per_visit_location_idx"
    ON "visit_sessions"("visit_id", "location_id")
    WHERE "status" IN ('ARRIVED', 'IN_PROGRESS');

ALTER TABLE "visit_sessions"
    ADD CONSTRAINT "visit_sessions_visit_id_fkey"
    FOREIGN KEY ("visit_id") REFERENCES "visits"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "visit_sessions"
    ADD CONSTRAINT "visit_sessions_department_id_fkey"
    FOREIGN KEY ("department_id") REFERENCES "departments"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "visit_sessions"
    ADD CONSTRAINT "visit_sessions_location_id_fkey"
    FOREIGN KEY ("location_id") REFERENCES "locations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "visit_sessions"
    ADD CONSTRAINT "visit_sessions_host_user_id_fkey"
    FOREIGN KEY ("host_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "visit_sessions"
    ADD CONSTRAINT "visit_sessions_started_by_user_id_fkey"
    FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "visit_sessions"
    ADD CONSTRAINT "visit_sessions_completed_by_user_id_fkey"
    FOREIGN KEY ("completed_by_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
