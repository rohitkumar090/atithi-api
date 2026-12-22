-- CreateEnum
CREATE TYPE "VisitRequestStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "VisitStatus" AS ENUM ('APPROVED', 'ON_SITE', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "VisitEmailStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "visit_requests" (
    "id" UUID NOT NULL,
    "request_number" VARCHAR(40) NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "gate_location_id" UUID NOT NULL,
    "host_user_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "destination_location_id" UUID NOT NULL,
    "visitor_type" VARCHAR(24) NOT NULL DEFAULT 'NEW',
    "visit_type_code" VARCHAR(40) NOT NULL DEFAULT 'WALK_IN',
    "arrival_mode" VARCHAR(24) NOT NULL DEFAULT 'WALK_IN',
    "visitor_name" VARCHAR(180) NOT NULL,
    "visitor_email" VARCHAR(254) NOT NULL,
    "visitor_phone" VARCHAR(30) NOT NULL,
    "visitor_organization" VARCHAR(180),
    "purpose" VARCHAR(1000) NOT NULL,
    "notes" VARCHAR(2000),
    "expected_start_at" TIMESTAMPTZ(6) NOT NULL,
    "expected_end_at" TIMESTAMPTZ(6) NOT NULL,
    "additional_persons" JSONB NOT NULL DEFAULT '[]',
    "belongings" JSONB NOT NULL DEFAULT '[]',
    "status" "VisitRequestStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "decision_by_user_id" UUID,
    "decision_at" TIMESTAMPTZ(6),
    "decision_reason" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "visit_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visits" (
    "id" UUID NOT NULL,
    "visit_number" VARCHAR(40) NOT NULL,
    "request_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "gate_location_id" UUID NOT NULL,
    "host_user_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "destination_location_id" UUID NOT NULL,
    "visitor_name" VARCHAR(180) NOT NULL,
    "visitor_email" VARCHAR(254) NOT NULL,
    "visitor_phone" VARCHAR(30) NOT NULL,
    "visitor_organization" VARCHAR(180),
    "visitor_photo_key" VARCHAR(100),
    "visit_type_code" VARCHAR(40) NOT NULL DEFAULT 'WALK_IN',
    "arrival_mode" VARCHAR(24) NOT NULL DEFAULT 'WALK_IN',
    "purpose" VARCHAR(1000) NOT NULL,
    "notes" VARCHAR(2000),
    "expected_start_at" TIMESTAMPTZ(6) NOT NULL,
    "expected_end_at" TIMESTAMPTZ(6) NOT NULL,
    "additional_persons" JSONB NOT NULL DEFAULT '[]',
    "belongings" JSONB NOT NULL DEFAULT '[]',
    "status" "VisitStatus" NOT NULL DEFAULT 'APPROVED',
    "email_status" "VisitEmailStatus" NOT NULL DEFAULT 'PENDING',
    "email_sent_at" TIMESTAMPTZ(6),
    "pass_issued_at" TIMESTAMPTZ(6),
    "actual_first_entry_at" TIMESTAMPTZ(6),
    "actual_final_exit_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_access_grants" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "approved_by_user_id" UUID NOT NULL,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_until" TIMESTAMPTZ(6) NOT NULL,
    "status" VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_access_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_passes" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "issued_by_id" UUID,

    CONSTRAINT "visit_passes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_presence_periods" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "sequence_no" INTEGER NOT NULL,
    "entry_location_id" UUID NOT NULL,
    "entry_guard_user_id" UUID NOT NULL,
    "entered_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "exit_location_id" UUID,
    "exit_guard_user_id" UUID,
    "exited_at" TIMESTAMPTZ(6),

    CONSTRAINT "visit_presence_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_events" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "event_type" VARCHAR(60) NOT NULL,
    "from_status" VARCHAR(24),
    "to_status" VARCHAR(24),
    "reason" VARCHAR(1000),
    "event_data" JSONB,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "checkpoint_scans" (
    "id" UUID NOT NULL,
    "visit_id" UUID,
    "visit_pass_id" UUID,
    "location_id" UUID NOT NULL,
    "scanned_by_user_id" UUID NOT NULL,
    "scan_type" VARCHAR(30) NOT NULL,
    "decision" VARCHAR(20) NOT NULL,
    "denial_reason" VARCHAR(60),
    "scanned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "checkpoint_scans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "category" VARCHAR(40) NOT NULL,
    "title" VARCHAR(180) NOT NULL,
    "message" VARCHAR(1000) NOT NULL,
    "entity_type" VARCHAR(40),
    "entity_id" UUID,
    "deduplication_key" VARCHAR(180),
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "visit_requests_request_number_key" ON "visit_requests"("request_number");

-- CreateIndex
CREATE INDEX "visit_requests_host_user_id_status_created_at_idx" ON "visit_requests"("host_user_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "visit_requests_gate_location_id_status_created_at_idx" ON "visit_requests"("gate_location_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "visit_requests_organization_id_status_created_at_idx" ON "visit_requests"("organization_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "visits_visit_number_key" ON "visits"("visit_number");

-- CreateIndex
CREATE UNIQUE INDEX "visits_request_id_key" ON "visits"("request_id");

-- CreateIndex
CREATE INDEX "visits_host_user_id_expected_start_at_idx" ON "visits"("host_user_id", "expected_start_at");

-- CreateIndex
CREATE INDEX "visits_gate_location_id_status_expected_start_at_idx" ON "visits"("gate_location_id", "status", "expected_start_at");

-- CreateIndex
CREATE INDEX "visits_department_id_expected_start_at_idx" ON "visits"("department_id", "expected_start_at");

-- CreateIndex
CREATE INDEX "visit_access_grants_visit_id_status_idx" ON "visit_access_grants"("visit_id", "status");

-- CreateIndex
CREATE INDEX "visit_access_grants_location_id_status_valid_from_valid_unt_idx" ON "visit_access_grants"("location_id", "status", "valid_from", "valid_until");

-- CreateIndex
CREATE UNIQUE INDEX "visit_passes_token_hash_key" ON "visit_passes"("token_hash");

-- CreateIndex
CREATE INDEX "visit_passes_visit_id_revoked_at_expires_at_idx" ON "visit_passes"("visit_id", "revoked_at", "expires_at");

-- CreateIndex
CREATE INDEX "visit_presence_periods_visit_id_exited_at_idx" ON "visit_presence_periods"("visit_id", "exited_at");

-- CreateIndex
CREATE UNIQUE INDEX "visit_presence_periods_visit_id_sequence_no_key" ON "visit_presence_periods"("visit_id", "sequence_no");

-- A visit may have multiple closed presence periods, but only one open period.
CREATE UNIQUE INDEX "visit_presence_periods_one_open_per_visit_idx" ON "visit_presence_periods"("visit_id") WHERE "exited_at" IS NULL;

-- CreateIndex
CREATE INDEX "visit_events_visit_id_occurred_at_idx" ON "visit_events"("visit_id", "occurred_at");

-- CreateIndex
CREATE INDEX "checkpoint_scans_location_id_scanned_at_idx" ON "checkpoint_scans"("location_id", "scanned_at");

-- CreateIndex
CREATE INDEX "checkpoint_scans_visit_id_scanned_at_idx" ON "checkpoint_scans"("visit_id", "scanned_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_deduplication_key_key" ON "notifications"("deduplication_key");

-- CreateIndex
CREATE INDEX "notifications_recipient_user_id_read_at_created_at_idx" ON "notifications"("recipient_user_id", "read_at", "created_at");

-- CreateIndex
CREATE INDEX "employee_profiles_department_id_host_available_idx" ON "employee_profiles"("department_id", "host_available");

-- AddForeignKey
ALTER TABLE "visit_requests" ADD CONSTRAINT "visit_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_requests" ADD CONSTRAINT "visit_requests_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_requests" ADD CONSTRAINT "visit_requests_host_user_id_fkey" FOREIGN KEY ("host_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_requests" ADD CONSTRAINT "visit_requests_decision_by_user_id_fkey" FOREIGN KEY ("decision_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_requests" ADD CONSTRAINT "visit_requests_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_requests" ADD CONSTRAINT "visit_requests_gate_location_id_fkey" FOREIGN KEY ("gate_location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_requests" ADD CONSTRAINT "visit_requests_destination_location_id_fkey" FOREIGN KEY ("destination_location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "visit_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_host_user_id_fkey" FOREIGN KEY ("host_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_gate_location_id_fkey" FOREIGN KEY ("gate_location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_destination_location_id_fkey" FOREIGN KEY ("destination_location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_access_grants" ADD CONSTRAINT "visit_access_grants_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_access_grants" ADD CONSTRAINT "visit_access_grants_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_access_grants" ADD CONSTRAINT "visit_access_grants_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_passes" ADD CONSTRAINT "visit_passes_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_passes" ADD CONSTRAINT "visit_passes_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_presence_periods" ADD CONSTRAINT "visit_presence_periods_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_presence_periods" ADD CONSTRAINT "visit_presence_periods_entry_location_id_fkey" FOREIGN KEY ("entry_location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_presence_periods" ADD CONSTRAINT "visit_presence_periods_exit_location_id_fkey" FOREIGN KEY ("exit_location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_presence_periods" ADD CONSTRAINT "visit_presence_periods_entry_guard_user_id_fkey" FOREIGN KEY ("entry_guard_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_presence_periods" ADD CONSTRAINT "visit_presence_periods_exit_guard_user_id_fkey" FOREIGN KEY ("exit_guard_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_events" ADD CONSTRAINT "visit_events_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_events" ADD CONSTRAINT "visit_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkpoint_scans" ADD CONSTRAINT "checkpoint_scans_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkpoint_scans" ADD CONSTRAINT "checkpoint_scans_visit_pass_id_fkey" FOREIGN KEY ("visit_pass_id") REFERENCES "visit_passes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkpoint_scans" ADD CONSTRAINT "checkpoint_scans_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "checkpoint_scans" ADD CONSTRAINT "checkpoint_scans_scanned_by_user_id_fkey" FOREIGN KEY ("scanned_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

