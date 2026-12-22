ALTER TABLE "auth_sessions"
ADD COLUMN "impersonator_session_id" UUID;

CREATE INDEX "auth_sessions_impersonator_session_id_idx"
ON "auth_sessions"("impersonator_session_id");

ALTER TABLE "auth_sessions"
ADD CONSTRAINT "auth_sessions_impersonator_session_id_fkey"
FOREIGN KEY ("impersonator_session_id")
REFERENCES "auth_sessions"("id")
ON DELETE CASCADE
ON UPDATE CASCADE;

INSERT INTO "permissions" ("id", "code", "name", "module")
VALUES (gen_random_uuid(), 'user.impersonate', 'Impersonate users', 'Users')
ON CONFLICT ("code") DO UPDATE
SET "name" = EXCLUDED."name", "module" = EXCLUDED."module";

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."is_system_role" = true
  AND role."code" = 'SUPER_ADMIN'
  AND permission."code" = 'user.impersonate'
ON CONFLICT DO NOTHING;
