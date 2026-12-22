-- Role catalog and guard-duty permissions.
-- Kept system roles: Super Admin, HOD, Employee.
-- Removed roles: Organization Admin, Store Officer, Auditor, Department Guard.
-- New guard roles: Department Gate Guard, Multi-Gate Guard (Main Gate Guard kept).

INSERT INTO "permissions" ("id", "code", "name", "module")
VALUES
    (gen_random_uuid(), 'guard-duty.view-own', 'View own duty status', 'Guard Duty'),
    (gen_random_uuid(), 'guard-duty.start', 'Start duty', 'Guard Duty'),
    (gen_random_uuid(), 'guard-duty.end', 'End duty', 'Guard Duty'),
    (gen_random_uuid(), 'guard-duty.scan-location-qr', 'Scan location QR', 'Guard Duty'),
    (gen_random_uuid(), 'guard-duty.transfer', 'Transfer duty', 'Guard Duty'),
    (gen_random_uuid(), 'guard-duty.takeover', 'Accept duty handover', 'Guard Duty'),
    (gen_random_uuid(), 'guard-duty.view-history', 'View own duty history', 'Guard Duty'),
    (gen_random_uuid(), 'guard-duty.temporary-away', 'Mark temporarily away', 'Guard Duty'),
    (gen_random_uuid(), 'guard-duty.resume', 'Resume duty', 'Guard Duty'),
    (gen_random_uuid(), 'guard-access.view', 'View guard access configuration', 'Guard Access'),
    (gen_random_uuid(), 'guard-access.manage', 'Manage guard access configuration', 'Guard Access'),
    (gen_random_uuid(), 'guard-access.assign-profile', 'Assign guard access profile', 'Guard Access'),
    (gen_random_uuid(), 'guard-access.assign-locations', 'Assign eligible gate locations', 'Guard Access'),
    (gen_random_uuid(), 'guard-access.manage-temporary-access', 'Manage temporary gate access', 'Guard Access'),
    (gen_random_uuid(), 'location-qr.view', 'View location QR', 'Location QR'),
    (gen_random_uuid(), 'location-qr.generate', 'Generate location QR', 'Location QR'),
    (gen_random_uuid(), 'location-qr.regenerate', 'Regenerate location QR', 'Location QR'),
    (gen_random_uuid(), 'location-qr.revoke', 'Revoke location QR', 'Location QR'),
    (gen_random_uuid(), 'location-qr.print', 'Print or download location QR', 'Location QR'),
    (gen_random_uuid(), 'guard-duty.view-all', 'View all duty sessions', 'Guard Duty Admin'),
    (gen_random_uuid(), 'guard-duty.view-coverage', 'View gate duty coverage', 'Guard Duty Admin'),
    (gen_random_uuid(), 'guard-duty.manage-sessions', 'Manage duty sessions', 'Guard Duty Admin'),
    (gen_random_uuid(), 'guard-duty.revoke-session', 'Revoke duty session', 'Guard Duty Admin'),
    (gen_random_uuid(), 'guard-duty.manage-handover', 'Manage duty handover', 'Guard Duty Admin'),
    (gen_random_uuid(), 'guard-duty.view-audit', 'View guard duty audit', 'Guard Duty Admin'),
    (gen_random_uuid(), 'visits.main-gate.view-all', 'View all organisation visits at the main gate', 'Visits'),
    (gen_random_uuid(), 'visits.main-gate.create', 'Create main gate walk-in requests', 'Visits'),
    (gen_random_uuid(), 'visits.main-gate.checkin', 'Main gate check-in', 'Visits'),
    (gen_random_uuid(), 'visits.main-gate.checkout', 'Main gate final checkout', 'Visits'),
    (gen_random_uuid(), 'visits.main-gate.scan', 'Scan visitor passes at the main gate', 'Visits'),
    (gen_random_uuid(), 'visits.department.scan', 'Scan visitor passes at a department gate', 'Visits'),
    (gen_random_uuid(), 'visits.department.overstay', 'Manage department overstay', 'Visits'),
    (gen_random_uuid(), 'visits.multigate.view', 'Operate at main gate and department gates', 'Visits')
ON CONFLICT ("code") DO UPDATE
SET "name" = EXCLUDED."name", "module" = EXCLUDED."module";

-- Keep the existing Department Guard assignments by moving them to the
-- renamed Department Gate Guard role.
INSERT INTO "roles" (
    "id", "organization_id", "code", "name", "description",
    "is_system_role", "is_active", "created_at", "updated_at"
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
        ('MAIN_GATE_GUARD', 'Main Gate Guard', 'Works at main entry and exit gates'),
        ('DEPARTMENT_GATE_GUARD', 'Department Gate Guard', 'Works at department gates and manages department entry and exit'),
        ('MULTI_GATE_GUARD', 'Multi-Gate Guard', 'Works at allowed main gates and department gates depending on the active duty location')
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

INSERT INTO "user_role_assignments" (
    "id", "user_id", "role_id", "assigned_by", "scope_type", "scope_key",
    "department_id", "location_id", "is_active", "created_at"
)
SELECT
    gen_random_uuid(),
    assignment."user_id",
    new_role."id",
    assignment."assigned_by",
    assignment."scope_type",
    assignment."scope_key",
    assignment."department_id",
    assignment."location_id",
    assignment."is_active",
    NOW()
FROM "user_role_assignments" AS assignment
JOIN "roles" AS old_role ON old_role."id" = assignment."role_id" AND old_role."code" = 'DEPARTMENT_GUARD'
JOIN "roles" AS new_role
  ON new_role."organization_id" = old_role."organization_id"
 AND new_role."code" = 'DEPARTMENT_GATE_GUARD'
ON CONFLICT ("user_id", "role_id", "scope_key") DO NOTHING;

-- Remove the retired roles and every link that points at them.
DELETE FROM "role_permissions"
WHERE "role_id" IN (
    SELECT "id" FROM "roles"
    WHERE "code" IN ('ORG_ADMIN', 'STORE_OFFICER', 'AUDITOR', 'DEPARTMENT_GUARD')
);

DELETE FROM "user_role_assignments"
WHERE "role_id" IN (
    SELECT "id" FROM "roles"
    WHERE "code" IN ('ORG_ADMIN', 'STORE_OFFICER', 'AUDITOR', 'DEPARTMENT_GUARD')
);

DELETE FROM "roles"
WHERE "code" IN ('ORG_ADMIN', 'STORE_OFFICER', 'AUDITOR', 'DEPARTMENT_GUARD');

-- Refresh the permissions of the managed roles so the seed and the migration
-- produce the same result.
DELETE FROM "role_permissions"
WHERE "role_id" IN (
    SELECT "id" FROM "roles"
    WHERE "code" IN (
        'SUPER_ADMIN', 'HOD', 'EMPLOYEE',
        'MAIN_GATE_GUARD', 'DEPARTMENT_GATE_GUARD', 'MULTI_GATE_GUARD'
    )
);

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
JOIN "permissions" AS permission ON (
    role."code" = 'SUPER_ADMIN'
    OR (role."code" = 'HOD' AND permission."code" IN (
        'employee.view', 'department.view', 'location.view',
        'visits.view', 'visits.department.view', 'visits.scan',
        'visits.access.approve', 'visits.extension.approve',
        'visits.extension.reject', 'visits.approve', 'visits.reject',
        'visits.pass.print'
    ))
    OR (role."code" = 'EMPLOYEE' AND permission."code" IN (
        'employee.view', 'visits.view', 'visits.approve', 'visits.reject',
        'visits.scan', 'visits.meeting.start', 'visits.meeting.complete',
        'visits.extension.request', 'visits.access.request', 'visits.pass.print'
    ))
    OR (role."code" IN ('MAIN_GATE_GUARD', 'MULTI_GATE_GUARD') AND permission."code" IN (
        'employee.view', 'location.view', 'visits.view', 'visits.create',
        'visits.checkin', 'visits.scan', 'visits.checkout', 'visits.pass.print',
        'visits.extension.approve', 'visits.extension.reject',
        'visits.main-gate.view-all', 'visits.main-gate.create',
        'visits.main-gate.checkin', 'visits.main-gate.checkout',
        'visits.main-gate.scan',
        'guard-duty.view-own', 'guard-duty.start', 'guard-duty.end',
        'guard-duty.scan-location-qr', 'guard-duty.transfer',
        'guard-duty.takeover',
        'guard-duty.view-history', 'guard-duty.temporary-away',
        'guard-duty.resume'
    ))
    OR (role."code" IN ('DEPARTMENT_GATE_GUARD', 'MULTI_GATE_GUARD') AND permission."code" IN (
        'employee.view', 'department.view', 'location.view', 'visits.view',
        'visits.department.view', 'visits.department.entry',
        'visits.department.exit', 'visits.department.scan',
        'visits.department.overstay', 'visits.scan', 'visits.pass.print',
        'visits.extension.approve', 'visits.extension.reject',
        'guard-duty.view-own', 'guard-duty.start', 'guard-duty.end',
        'guard-duty.scan-location-qr', 'guard-duty.transfer',
        'guard-duty.takeover',
        'guard-duty.view-history', 'guard-duty.temporary-away',
        'guard-duty.resume'
    ))
    OR (role."code" = 'MULTI_GATE_GUARD' AND permission."code" = 'visits.multigate.view')
);

-- Keep role names and descriptions stable.
UPDATE "roles" SET "name" = 'Super Admin' WHERE "code" = 'SUPER_ADMIN';
UPDATE "roles" SET "name" = 'HOD' WHERE "code" = 'HOD';
UPDATE "roles" SET "name" = 'Employee' WHERE "code" = 'EMPLOYEE';
