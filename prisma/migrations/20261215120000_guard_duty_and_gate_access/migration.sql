-- Guard Duty & Gate Access Management:
-- system roles stay in the existing roles table; these tables add location
-- eligibility, gate QR credentials, duty sessions, duty events and handovers.

CREATE TYPE "GuardGateScope" AS ENUM ('ALL', 'SELECTED');
CREATE TYPE "GuardAccessStatus" AS ENUM ('ACTIVE', 'REVOKED');
CREATE TYPE "GuardDutySessionStatus" AS ENUM ('ACTIVE', 'ENDED', 'TRANSFERRED', 'REVOKED');
CREATE TYPE "GuardDutyStartMethod" AS ENUM ('LOCATION_QR', 'ADMIN_OVERRIDE');
CREATE TYPE "GuardDutyEventType" AS ENUM (
    'DUTY_STARTED',
    'DUTY_ENDED',
    'DUTY_TRANSFERRED',
    'DUTY_TAKEN_OVER',
    'TEMPORARILY_AWAY',
    'DUTY_RESUMED',
    'SESSION_REVOKED',
    'LOCATION_VERIFIED',
    'ACTIVATION_DENIED'
);
CREATE TYPE "GuardDutyHandoverStatus" AS ENUM ('PENDING', 'ACCEPTED', 'CANCELLED');

CREATE TABLE "guard_access_profiles" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "main_gate_scope" "GuardGateScope" NOT NULL DEFAULT 'SELECTED',
    "department_gate_scope" "GuardGateScope" NOT NULL DEFAULT 'SELECTED',
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "guard_access_profiles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "guard_access_profiles_user_id_key" ON "guard_access_profiles"("user_id");

ALTER TABLE "guard_access_profiles"
    ADD CONSTRAINT "guard_access_profiles_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "guard_location_eligibilities" (
    "id" UUID NOT NULL,
    "guard_user_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "access_status" "GuardAccessStatus" NOT NULL DEFAULT 'ACTIVE',
    "is_temporary" BOOLEAN NOT NULL DEFAULT FALSE,
    "valid_from" TIMESTAMPTZ(6),
    "valid_until" TIMESTAMPTZ(6),
    "assigned_by" UUID,
    "reason" VARCHAR(500),
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "guard_location_eligibilities_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "guard_location_eligibilities_guard_user_id_location_id_is_te_key"
    ON "guard_location_eligibilities"("guard_user_id", "location_id", "is_temporary");
CREATE INDEX "guard_location_eligibilities_guard_user_id_access_status_idx"
    ON "guard_location_eligibilities"("guard_user_id", "access_status");
CREATE INDEX "guard_location_eligibilities_location_id_access_status_idx"
    ON "guard_location_eligibilities"("location_id", "access_status");

ALTER TABLE "guard_location_eligibilities"
    ADD CONSTRAINT "guard_location_eligibilities_guard_user_id_fkey"
    FOREIGN KEY ("guard_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "guard_location_eligibilities"
    ADD CONSTRAINT "guard_location_eligibilities_location_id_fkey"
    FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "guard_location_eligibilities"
    ADD CONSTRAINT "guard_location_eligibilities_assigned_by_fkey"
    FOREIGN KEY ("assigned_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "location_qr_credentials" (
    "id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "credential_reference" VARCHAR(40) NOT NULL,
    "credential_hash" VARCHAR(64) NOT NULL,
    "encrypted_credential" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
    "token_version" INTEGER NOT NULL DEFAULT 1,
    "generated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "generated_by" UUID,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by" UUID,
    CONSTRAINT "location_qr_credentials_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "location_qr_credentials_credential_reference_key"
    ON "location_qr_credentials"("credential_reference");
CREATE UNIQUE INDEX "location_qr_credentials_credential_hash_key"
    ON "location_qr_credentials"("credential_hash");
CREATE INDEX "location_qr_credentials_location_id_is_active_idx"
    ON "location_qr_credentials"("location_id", "is_active");

ALTER TABLE "location_qr_credentials"
    ADD CONSTRAINT "location_qr_credentials_location_id_fkey"
    FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "guard_duty_sessions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "guard_user_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "location_type_code" VARCHAR(40) NOT NULL,
    "department_id" UUID,
    "status" "GuardDutySessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "start_method" "GuardDutyStartMethod" NOT NULL DEFAULT 'LOCATION_QR',
    "location_qr_credential_id" UUID,
    "device_info" VARCHAR(255),
    "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMPTZ(6),
    "last_seen_at" TIMESTAMPTZ(6),
    "temporarily_away_since" TIMESTAMPTZ(6),
    "end_reason" VARCHAR(500),
    "ended_by" UUID,
    "max_duration_flagged_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "guard_duty_sessions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "guard_duty_sessions_guard_user_id_status_idx"
    ON "guard_duty_sessions"("guard_user_id", "status");
CREATE INDEX "guard_duty_sessions_location_id_status_idx"
    ON "guard_duty_sessions"("location_id", "status");
CREATE INDEX "guard_duty_sessions_status_started_at_idx"
    ON "guard_duty_sessions"("status", "started_at");

-- One guard can hold only one ACTIVE duty session. Several guards may hold
-- active sessions at the same location.
CREATE UNIQUE INDEX "guard_duty_sessions_one_active_per_guard_idx"
    ON "guard_duty_sessions"("guard_user_id")
    WHERE "status" = 'ACTIVE';

ALTER TABLE "guard_duty_sessions"
    ADD CONSTRAINT "guard_duty_sessions_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guard_duty_sessions"
    ADD CONSTRAINT "guard_duty_sessions_guard_user_id_fkey"
    FOREIGN KEY ("guard_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guard_duty_sessions"
    ADD CONSTRAINT "guard_duty_sessions_location_id_fkey"
    FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guard_duty_sessions"
    ADD CONSTRAINT "guard_duty_sessions_department_id_fkey"
    FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "guard_duty_sessions"
    ADD CONSTRAINT "guard_duty_sessions_location_qr_credential_id_fkey"
    FOREIGN KEY ("location_qr_credential_id") REFERENCES "location_qr_credentials"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "guard_duty_events" (
    "id" UUID NOT NULL,
    "duty_session_id" UUID,
    "guard_user_id" UUID NOT NULL,
    "location_id" UUID,
    "event_type" "GuardDutyEventType" NOT NULL,
    "event_time" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" VARCHAR(500),
    "performed_by" UUID,
    "metadata" JSONB,
    CONSTRAINT "guard_duty_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "guard_duty_events_duty_session_id_event_time_idx"
    ON "guard_duty_events"("duty_session_id", "event_time");
CREATE INDEX "guard_duty_events_guard_user_id_event_time_idx"
    ON "guard_duty_events"("guard_user_id", "event_time");

ALTER TABLE "guard_duty_events"
    ADD CONSTRAINT "guard_duty_events_duty_session_id_fkey"
    FOREIGN KEY ("duty_session_id") REFERENCES "guard_duty_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "guard_duty_events"
    ADD CONSTRAINT "guard_duty_events_guard_user_id_fkey"
    FOREIGN KEY ("guard_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guard_duty_events"
    ADD CONSTRAINT "guard_duty_events_performed_by_fkey"
    FOREIGN KEY ("performed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "guard_duty_handovers" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "outgoing_session_id" UUID NOT NULL,
    "outgoing_guard_id" UUID NOT NULL,
    "incoming_guard_id" UUID,
    "replacement_session_id" UUID,
    "location_id" UUID NOT NULL,
    "reason" VARCHAR(500),
    "status" "GuardDutyHandoverStatus" NOT NULL DEFAULT 'PENDING',
    "handover_at" TIMESTAMPTZ(6),
    "accepted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "guard_duty_handovers_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "guard_duty_handovers_outgoing_session_id_status_idx"
    ON "guard_duty_handovers"("outgoing_session_id", "status");
CREATE INDEX "guard_duty_handovers_location_id_status_idx"
    ON "guard_duty_handovers"("location_id", "status");

ALTER TABLE "guard_duty_handovers"
    ADD CONSTRAINT "guard_duty_handovers_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guard_duty_handovers"
    ADD CONSTRAINT "guard_duty_handovers_outgoing_session_id_fkey"
    FOREIGN KEY ("outgoing_session_id") REFERENCES "guard_duty_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "guard_duty_handovers"
    ADD CONSTRAINT "guard_duty_handovers_replacement_session_id_fkey"
    FOREIGN KEY ("replacement_session_id") REFERENCES "guard_duty_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "guard_duty_handovers"
    ADD CONSTRAINT "guard_duty_handovers_outgoing_guard_id_fkey"
    FOREIGN KEY ("outgoing_guard_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guard_duty_handovers"
    ADD CONSTRAINT "guard_duty_handovers_incoming_guard_id_fkey"
    FOREIGN KEY ("incoming_guard_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "guard_duty_handovers"
    ADD CONSTRAINT "guard_duty_handovers_location_id_fkey"
    FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Link visit activity to the duty session and location of the acting guard.
ALTER TABLE "visit_activity_logs"
    ADD COLUMN "guard_duty_session_id" UUID,
    ADD COLUMN "location_id" UUID;

CREATE INDEX "visit_activity_logs_guard_duty_session_id_idx"
    ON "visit_activity_logs"("guard_duty_session_id");

ALTER TABLE "visit_activity_logs"
    ADD CONSTRAINT "visit_activity_logs_guard_duty_session_id_fkey"
    FOREIGN KEY ("guard_duty_session_id") REFERENCES "guard_duty_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "visit_activity_logs"
    ADD CONSTRAINT "visit_activity_logs_location_id_fkey"
    FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
