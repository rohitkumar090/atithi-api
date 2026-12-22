INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" role
JOIN "permissions" permission
    ON permission."code" IN (
        'visits.extension.request',
        'visits.access.request'
    )
WHERE role."code" IN (
    'EMPLOYEE',
    'HOD',
    'MAIN_GATE_GUARD',
    'MULTI_GATE_GUARD'
)
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
