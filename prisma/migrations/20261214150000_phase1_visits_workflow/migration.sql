-- CreateEnum
CREATE TYPE "VisitStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "VisitContactChannel" AS ENUM ('EMAIL', 'PHONE');

-- CreateEnum
CREATE TYPE "VisitDepartmentAccessStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'INSIDE', 'EXITED', 'REJECTED');

-- CreateEnum
CREATE TYPE "VisitMeetingStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED');

-- CreateEnum
CREATE TYPE "VisitExtensionStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'REJECTED');

-- CreateTable
CREATE TABLE "contact_verifications" (
    "id" UUID NOT NULL,
    "channel" "VisitContactChannel" NOT NULL,
    "contact_normalized" VARCHAR(254) NOT NULL,
    "otp_hash" VARCHAR(64) NOT NULL,
    "otp_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "resend_available_at" TIMESTAMPTZ(6) NOT NULL,
    "verified_at" TIMESTAMPTZ(6),
    "verification_token_hash" VARCHAR(64),
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contact_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visits" (
    "id" UUID NOT NULL,
    "visit_number" VARCHAR(40) NOT NULL,
    "organization_id" UUID NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "main_gate_location_id" UUID NOT NULL,
    "host_user_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "destination_location_id" UUID NOT NULL,
    "visitor_name" VARCHAR(180) NOT NULL,
    "visitor_email" VARCHAR(254) NOT NULL,
    "visitor_phone" VARCHAR(30) NOT NULL,
    "visitor_id_type" VARCHAR(40),
    "visitor_id_number" VARCHAR(80),
    "visitor_photo_path" VARCHAR(255),
    "purpose" VARCHAR(1000) NOT NULL,
    "belongings_count" INTEGER NOT NULL DEFAULT 0,
    "arrival_mode" VARCHAR(40) NOT NULL,
    "arrival_mode_note" VARCHAR(180),
    "expected_departure_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "VisitStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "approval_requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "rejected_by_user_id" UUID,
    "rejected_at" TIMESTAMPTZ(6),
    "rejection_reason" VARCHAR(1000),
    "checked_in_at" TIMESTAMPTZ(6),
    "checked_in_by_user_id" UUID,
    "checked_out_at" TIMESTAMPTZ(6),
    "checked_out_by_user_id" UUID,
    "exit_gate_location_id" UUID,
    "main_gate_overstay_flagged_at" TIMESTAMPTZ(6),
    "override_reason" VARCHAR(1000),
    "email_verification_id" UUID,
    "phone_verification_id" UUID,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_passes" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "token" VARCHAR(64) NOT NULL,
    "issued_by_user_id" UUID,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "visit_passes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_department_access" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "requested_by_user_id" UUID,
    "status" "VisitDepartmentAccessStatus" NOT NULL DEFAULT 'APPROVED',
    "is_original" BOOLEAN NOT NULL DEFAULT false,
    "purpose" VARCHAR(1000),
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "rejected_by_user_id" UUID,
    "rejected_at" TIMESTAMPTZ(6),
    "rejection_reason" VARCHAR(1000),
    "entry_at" TIMESTAMPTZ(6),
    "entry_by_user_id" UUID,
    "expected_departure_at" TIMESTAMPTZ(6),
    "exit_at" TIMESTAMPTZ(6),
    "exit_by_user_id" UUID,
    "overstay_flagged_at" TIMESTAMPTZ(6),
    "return_to_original" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "visit_department_access_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_meetings" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "department_access_id" UUID NOT NULL,
    "host_user_id" UUID NOT NULL,
    "status" "VisitMeetingStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(6),
    "started_by_user_id" UUID NOT NULL,
    "ended_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_meetings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_time_extension_requests" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "department_access_id" UUID NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "current_departure_at" TIMESTAMPTZ(6) NOT NULL,
    "requested_departure_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" VARCHAR(1000) NOT NULL,
    "requires_main_gate_approval" BOOLEAN NOT NULL DEFAULT false,
    "department_decided_by_user_id" UUID,
    "department_decided_at" TIMESTAMPTZ(6),
    "main_gate_decided_by_user_id" UUID,
    "main_gate_decided_at" TIMESTAMPTZ(6),
    "status" "VisitExtensionStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "decision_reason" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "visit_time_extension_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_access_links" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_access_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_activity_logs" (
    "id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "event_type" VARCHAR(60) NOT NULL,
    "summary" VARCHAR(500),
    "metadata" JSONB,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_activity_logs_pkey" PRIMARY KEY ("id")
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
CREATE UNIQUE INDEX "contact_verifications_verification_token_hash_key" ON "contact_verifications"("verification_token_hash");

-- CreateIndex
CREATE INDEX "contact_verifications_channel_contact_normalized_created_at_idx" ON "contact_verifications"("channel", "contact_normalized", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "visits_visit_number_key" ON "visits"("visit_number");

-- CreateIndex
CREATE INDEX "visits_organization_id_status_created_at_idx" ON "visits"("organization_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "visits_host_user_id_status_idx" ON "visits"("host_user_id", "status");

-- CreateIndex
CREATE INDEX "visits_main_gate_location_id_status_idx" ON "visits"("main_gate_location_id", "status");

-- CreateIndex
CREATE INDEX "visits_department_id_status_idx" ON "visits"("department_id", "status");

-- CreateIndex
CREATE INDEX "visits_status_expected_departure_at_idx" ON "visits"("status", "expected_departure_at");

-- CreateIndex
CREATE UNIQUE INDEX "visit_passes_visit_id_key" ON "visit_passes"("visit_id");

-- CreateIndex
CREATE UNIQUE INDEX "visit_passes_token_key" ON "visit_passes"("token");

-- CreateIndex
CREATE INDEX "visit_department_access_visit_id_status_idx" ON "visit_department_access"("visit_id", "status");

-- CreateIndex
CREATE INDEX "visit_department_access_department_id_status_idx" ON "visit_department_access"("department_id", "status");

-- CreateIndex
CREATE INDEX "visit_department_access_location_id_status_idx" ON "visit_department_access"("location_id", "status");

-- CreateIndex
CREATE INDEX "visit_department_access_status_expected_departure_at_idx" ON "visit_department_access"("status", "expected_departure_at");

-- CreateIndex
CREATE INDEX "visit_meetings_visit_id_status_idx" ON "visit_meetings"("visit_id", "status");

-- CreateIndex
CREATE INDEX "visit_meetings_department_access_id_status_idx" ON "visit_meetings"("department_access_id", "status");

-- CreateIndex
CREATE INDEX "visit_time_extension_requests_visit_id_status_idx" ON "visit_time_extension_requests"("visit_id", "status");

-- CreateIndex
CREATE INDEX "visit_time_extension_requests_status_created_at_idx" ON "visit_time_extension_requests"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "visit_access_links_token_hash_key" ON "visit_access_links"("token_hash");

-- CreateIndex
CREATE INDEX "visit_access_links_visit_id_expires_at_idx" ON "visit_access_links"("visit_id", "expires_at");

-- CreateIndex
CREATE INDEX "visit_activity_logs_visit_id_occurred_at_idx" ON "visit_activity_logs"("visit_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_deduplication_key_key" ON "notifications"("deduplication_key");

-- CreateIndex
CREATE INDEX "notifications_recipient_user_id_read_at_created_at_idx" ON "notifications"("recipient_user_id", "read_at", "created_at");

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_host_user_id_fkey" FOREIGN KEY ("host_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_checked_in_by_user_id_fkey" FOREIGN KEY ("checked_in_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_checked_out_by_user_id_fkey" FOREIGN KEY ("checked_out_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_main_gate_location_id_fkey" FOREIGN KEY ("main_gate_location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_destination_location_id_fkey" FOREIGN KEY ("destination_location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_exit_gate_location_id_fkey" FOREIGN KEY ("exit_gate_location_id") REFERENCES "locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_passes" ADD CONSTRAINT "visit_passes_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_department_access" ADD CONSTRAINT "visit_department_access_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_department_access" ADD CONSTRAINT "visit_department_access_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_department_access" ADD CONSTRAINT "visit_department_access_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_meetings" ADD CONSTRAINT "visit_meetings_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_meetings" ADD CONSTRAINT "visit_meetings_department_access_id_fkey" FOREIGN KEY ("department_access_id") REFERENCES "visit_department_access"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_time_extension_requests" ADD CONSTRAINT "visit_time_extension_requests_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_time_extension_requests" ADD CONSTRAINT "visit_time_extension_requests_department_access_id_fkey" FOREIGN KEY ("department_access_id") REFERENCES "visit_department_access"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_access_links" ADD CONSTRAINT "visit_access_links_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_activity_logs" ADD CONSTRAINT "visit_activity_logs_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_activity_logs" ADD CONSTRAINT "visit_activity_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

