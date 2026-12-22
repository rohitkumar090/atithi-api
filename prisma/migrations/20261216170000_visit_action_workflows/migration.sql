ALTER TABLE "visit_department_access"
    ADD COLUMN "host_user_id" UUID,
    ADD COLUMN "approval_contact_user_id" UUID,
    ADD COLUMN "approval_medium" VARCHAR(20),
    ADD COLUMN "approval_note" VARCHAR(500),
    ADD COLUMN "requested_main_gate_exit_at" TIMESTAMPTZ(6);

ALTER TABLE "visit_time_extension_requests"
    ADD COLUMN "current_main_gate_departure_at" TIMESTAMPTZ(6),
    ADD COLUMN "workflow_stage" VARCHAR(30) NOT NULL DEFAULT 'LEGACY';

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" role
JOIN "permissions" permission
    ON permission."code" IN (
        'visits.extension.request',
        'visits.access.request',
        'visits.access.approve'
    )
WHERE role."code" IN (
    'MAIN_GATE_GUARD',
    'MULTI_GATE_GUARD'
)
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" role
JOIN "permissions" permission
    ON permission."code" = 'visits.extension.request'
WHERE role."code" = 'DEPARTMENT_GATE_GUARD'
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
