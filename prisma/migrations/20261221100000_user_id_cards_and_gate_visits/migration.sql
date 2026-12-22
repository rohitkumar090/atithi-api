CREATE TYPE "UserGateVisitStatus" AS ENUM ('INSIDE', 'COMPLETED');
CREATE TYPE "UserGateEventDirection" AS ENUM ('IN', 'OUT');

ALTER TABLE "users"
    ADD COLUMN "profile_photo_path" VARCHAR(255);

CREATE SEQUENCE "user_card_number_sequence" START WITH 1 INCREMENT BY 1;

CREATE TABLE "user_identity_cards" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "card_number" VARCHAR(30) NOT NULL,
    "qr_token" VARCHAR(64) NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "user_identity_cards_pkey" PRIMARY KEY ("id")
);

INSERT INTO "user_identity_cards" ("id", "user_id", "card_number", "qr_token")
SELECT
    gen_random_uuid(),
    u."id",
    'AT-' || lpad(nextval('"user_card_number_sequence"')::text, 6, '0'),
    gen_random_uuid()::text
FROM "users" u
WHERE u."deleted_at" IS NULL;

CREATE UNIQUE INDEX "user_identity_cards_user_id_key" ON "user_identity_cards"("user_id");
CREATE UNIQUE INDEX "user_identity_cards_card_number_key" ON "user_identity_cards"("card_number");
CREATE UNIQUE INDEX "user_identity_cards_qr_token_key" ON "user_identity_cards"("qr_token");

ALTER TABLE "user_identity_cards"
    ADD CONSTRAINT "user_identity_cards_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "user_gate_visits" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "attendance_date" DATE NOT NULL,
    "status" "UserGateVisitStatus" NOT NULL DEFAULT 'INSIDE',
    "checked_in_at" TIMESTAMPTZ(6) NOT NULL,
    "checked_out_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "user_gate_visits_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "user_gate_events" (
    "id" UUID NOT NULL,
    "user_gate_visit_id" UUID NOT NULL,
    "direction" "UserGateEventDirection" NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "location_id" UUID NOT NULL,
    "guard_user_id" UUID NOT NULL,
    "guard_duty_session_id" UUID,
    CONSTRAINT "user_gate_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_gate_visits_user_id_attendance_date_key"
    ON "user_gate_visits"("user_id", "attendance_date");
CREATE INDEX "user_gate_visits_organization_id_attendance_date_status_idx"
    ON "user_gate_visits"("organization_id", "attendance_date", "status");
CREATE INDEX "user_gate_events_user_gate_visit_id_occurred_at_idx"
    ON "user_gate_events"("user_gate_visit_id", "occurred_at");

ALTER TABLE "user_gate_visits"
    ADD CONSTRAINT "user_gate_visits_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "user_gate_visits_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "user_gate_events"
    ADD CONSTRAINT "user_gate_events_user_gate_visit_id_fkey"
    FOREIGN KEY ("user_gate_visit_id") REFERENCES "user_gate_visits"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "user_gate_events_location_id_fkey"
    FOREIGN KEY ("location_id") REFERENCES "locations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "user_gate_events_guard_user_id_fkey"
    FOREIGN KEY ("guard_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "user_gate_events_guard_duty_session_id_fkey"
    FOREIGN KEY ("guard_duty_session_id") REFERENCES "guard_duty_sessions"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
