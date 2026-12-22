UPDATE "visit_department_access"
SET "requested_by_user_id" = NULL
WHERE "requested_by_user_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = "requested_by_user_id");

UPDATE "visit_department_access"
SET "approved_by_user_id" = NULL
WHERE "approved_by_user_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = "approved_by_user_id");

UPDATE "visit_department_access"
SET "host_user_id" = NULL
WHERE "host_user_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = "host_user_id");

UPDATE "visit_department_access"
SET "approval_contact_user_id" = NULL
WHERE "approval_contact_user_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = "approval_contact_user_id");

UPDATE "visit_department_access"
SET "rejected_by_user_id" = NULL
WHERE "rejected_by_user_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = "rejected_by_user_id");

UPDATE "visit_department_access"
SET "main_gate_approved_by_user_id" = NULL
WHERE "main_gate_approved_by_user_id" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = "main_gate_approved_by_user_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visit_department_access_requested_by_user_id_fkey') THEN
    ALTER TABLE "visit_department_access"
      ADD CONSTRAINT "visit_department_access_requested_by_user_id_fkey"
      FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visit_department_access_approved_by_user_id_fkey') THEN
    ALTER TABLE "visit_department_access"
      ADD CONSTRAINT "visit_department_access_approved_by_user_id_fkey"
      FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visit_department_access_host_user_id_fkey') THEN
    ALTER TABLE "visit_department_access"
      ADD CONSTRAINT "visit_department_access_host_user_id_fkey"
      FOREIGN KEY ("host_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visit_department_access_approval_contact_user_id_fkey') THEN
    ALTER TABLE "visit_department_access"
      ADD CONSTRAINT "visit_department_access_approval_contact_user_id_fkey"
      FOREIGN KEY ("approval_contact_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visit_department_access_rejected_by_user_id_fkey') THEN
    ALTER TABLE "visit_department_access"
      ADD CONSTRAINT "visit_department_access_rejected_by_user_id_fkey"
      FOREIGN KEY ("rejected_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visit_department_access_main_gate_approved_by_user_id_fkey') THEN
    ALTER TABLE "visit_department_access"
      ADD CONSTRAINT "visit_department_access_main_gate_approved_by_user_id_fkey"
      FOREIGN KEY ("main_gate_approved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
