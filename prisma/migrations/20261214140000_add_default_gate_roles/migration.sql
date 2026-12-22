INSERT INTO "roles" (
    "id",
    "organization_id",
    "code",
    "name",
    "description",
    "is_system_role",
    "is_active",
    "created_at",
    "updated_at"
)
SELECT
    gen_random_uuid(),
    organization."id",
    role_data."code",
    role_data."name",
    role_data."description",
    TRUE,
    TRUE,
    NOW(),
    NOW()
FROM "organizations" AS organization
CROSS JOIN (
    VALUES
        ('MAIN_GATE_GUARD', 'Main Gate Guard', 'Main gate security role'),
        ('DEPARTMENT_GUARD', 'Department Guard', 'Department security role')
) AS role_data("code", "name", "description")
ON CONFLICT ("organization_id", "code")
DO UPDATE SET
    "name" = EXCLUDED."name",
    "description" = EXCLUDED."description",
    "is_system_role" = TRUE,
    "is_active" = TRUE,
    "deleted_at" = NULL,
    "deleted_by" = NULL,
    "updated_at" = NOW();

DELETE FROM "role_permissions"
WHERE "role_id" IN (
    SELECT "id"
    FROM "roles"
    WHERE "code" IN ('MAIN_GATE_GUARD', 'DEPARTMENT_GUARD')
);

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
JOIN "permissions" AS permission
  ON (role."code" = 'MAIN_GATE_GUARD' AND permission."code" IN ('employee.view', 'location.view'))
  OR (role."code" = 'DEPARTMENT_GUARD' AND permission."code" IN ('employee.view', 'department.view', 'location.view'))
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
