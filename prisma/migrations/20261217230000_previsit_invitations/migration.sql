CREATE TYPE "PreVisitInvitationStatus" AS ENUM (
    'PENDING_CONFIRMATION',
    'CONFIRMED',
    'CANCELLED',
    'EXPIRED'
);

ALTER TABLE "visits"
    ADD COLUMN "expected_arrival_at" TIMESTAMPTZ(6),
    ALTER COLUMN "arrival_mode" DROP NOT NULL;

CREATE TABLE "pre_visit_invitations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "host_user_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "main_gate_location_id" UUID NOT NULL,
    "destination_location_id" UUID NOT NULL,
    "visitor_name" VARCHAR(180) NOT NULL,
    "visitor_email" VARCHAR(254) NOT NULL,
    "expected_arrival_at" TIMESTAMPTZ(6) NOT NULL,
    "expected_departure_at" TIMESTAMPTZ(6) NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "PreVisitInvitationStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION',
    "visit_id" UUID,
    "confirmed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "pre_visit_invitations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "pre_visit_invitations_token_hash_key"
    ON "pre_visit_invitations"("token_hash");
CREATE UNIQUE INDEX "pre_visit_invitations_visit_id_key"
    ON "pre_visit_invitations"("visit_id");
CREATE INDEX "pre_visit_invitations_host_user_id_status_created_at_idx"
    ON "pre_visit_invitations"("host_user_id", "status", "created_at");
CREATE INDEX "pre_visit_invitations_status_expires_at_idx"
    ON "pre_visit_invitations"("status", "expires_at");

ALTER TABLE "pre_visit_invitations"
    ADD CONSTRAINT "pre_visit_invitations_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pre_visit_invitations"
    ADD CONSTRAINT "pre_visit_invitations_host_user_id_fkey"
    FOREIGN KEY ("host_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pre_visit_invitations"
    ADD CONSTRAINT "pre_visit_invitations_department_id_fkey"
    FOREIGN KEY ("department_id") REFERENCES "departments"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pre_visit_invitations"
    ADD CONSTRAINT "pre_visit_invitations_main_gate_location_id_fkey"
    FOREIGN KEY ("main_gate_location_id") REFERENCES "locations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pre_visit_invitations"
    ADD CONSTRAINT "pre_visit_invitations_destination_location_id_fkey"
    FOREIGN KEY ("destination_location_id") REFERENCES "locations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "pre_visit_invitations"
    ADD CONSTRAINT "pre_visit_invitations_visit_id_fkey"
    FOREIGN KEY ("visit_id") REFERENCES "visits"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "permissions" ("id", "code", "name", "module", "description")
VALUES (
    gen_random_uuid(),
    'visits.previsit.create',
    'Create pre-visit invitations',
    'Visits',
    'Invite a visitor to confirm a scheduled pre-visit'
)
ON CONFLICT ("code") DO UPDATE SET
    "name" = EXCLUDED."name",
    "module" = EXCLUDED."module",
    "description" = EXCLUDED."description";

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."code" IN ('EMPLOYEE', 'SUPER_ADMIN')
  AND permission."code" = 'visits.previsit.create'
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
