-- Extra workflow columns: how a contact was verified, and the second-level
-- main gate approval for another department access request.

ALTER TABLE "contact_verifications"
    ADD COLUMN "verified_via" VARCHAR(20);

ALTER TABLE "contact_verifications"
    ADD COLUMN "verified_note" VARCHAR(255);

ALTER TABLE "visit_department_access"
    ADD COLUMN "requires_main_gate_approval" BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN "main_gate_approved_by_user_id" UUID,
    ADD COLUMN "main_gate_approved_at" TIMESTAMPTZ(6);

ALTER TABLE "visit_department_access"
    ADD CONSTRAINT "visit_department_access_main_gate_approved_by_user_id_fkey"
    FOREIGN KEY ("main_gate_approved_by_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "visit_department_access_requires_main_gate_idx"
    ON "visit_department_access" ("requires_main_gate_approval", "status");
