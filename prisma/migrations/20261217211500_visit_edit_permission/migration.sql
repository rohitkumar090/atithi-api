INSERT INTO "permissions" ("id", "code", "name", "module", "description")
VALUES (
    gen_random_uuid(),
    'visits.edit',
    'Edit visits and visitor photos',
    'Visits',
    'Edit visitor details and replace visitor photos'
)
ON CONFLICT ("code") DO UPDATE SET
    "name" = EXCLUDED."name",
    "module" = EXCLUDED."module",
    "description" = EXCLUDED."description";

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."code" = 'SUPER_ADMIN'
  AND permission."code" = 'visits.edit'
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
