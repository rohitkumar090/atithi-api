-- Phase 1 visit permissions.
-- The catalogue is idempotent and the Super Admin role receives every visit
-- permission, so a newly added permission is always usable by the bootstrap
-- administrator without a manual role edit.

INSERT INTO "permissions" ("id", "code", "name", "module", "description")
VALUES
    (gen_random_uuid(), 'visits.view', 'View visits', 'Visits', 'Open the visit register and visit details'),
    (gen_random_uuid(), 'visits.create', 'Create walk-in visits', 'Visits', 'Register a walk-in visitor request at a main gate'),
    (gen_random_uuid(), 'visits.approve', 'Approve visit requests', 'Visits', 'Approve a pending host visit request'),
    (gen_random_uuid(), 'visits.reject', 'Reject visit requests', 'Visits', 'Reject a pending host visit request'),
    (gen_random_uuid(), 'visits.checkin', 'Check in visitors', 'Visits', 'Capture the visitor photo and issue the pass at the main gate'),
    (gen_random_uuid(), 'visits.scan', 'Scan visitor passes', 'Visits', 'Scan a visitor QR pass'),
    (gen_random_uuid(), 'visits.department.view', 'View department visitors', 'Visits', 'See visitors authorised for an assigned department'),
    (gen_random_uuid(), 'visits.department.entry', 'Record department entry', 'Visits', 'Record department entry and the expected department departure'),
    (gen_random_uuid(), 'visits.department.exit', 'Record department exit', 'Visits', 'Record department exit'),
    (gen_random_uuid(), 'visits.meeting.start', 'Start visitor meetings', 'Visits', 'Start a host meeting for a visitor'),
    (gen_random_uuid(), 'visits.meeting.complete', 'Complete visitor meetings', 'Visits', 'Complete a host meeting'),
    (gen_random_uuid(), 'visits.extension.request', 'Request time extensions', 'Visits', 'Request more time for a visit'),
    (gen_random_uuid(), 'visits.extension.approve', 'Approve time extensions', 'Visits', 'Approve a visit time extension'),
    (gen_random_uuid(), 'visits.extension.reject', 'Reject time extensions', 'Visits', 'Reject a visit time extension'),
    (gen_random_uuid(), 'visits.checkout', 'Complete main gate checkout', 'Visits', 'Complete the final main gate checkout'),
    (gen_random_uuid(), 'visits.pass.print', 'Print visitor passes', 'Visits', 'Print or reprint a visitor pass'),
    (gen_random_uuid(), 'visits.access.request', 'Request another department access', 'Visits', 'Create a visitor link to request access to another department'),
    (gen_random_uuid(), 'visits.access.approve', 'Approve another department access', 'Visits', 'Approve or reject another department access request'),
    (gen_random_uuid(), 'visits.override', 'Override checkout blocks', 'Visits', 'Override a blocked checkout with a recorded reason')
ON CONFLICT ("code") DO UPDATE SET
    "name" = EXCLUDED."name",
    "module" = EXCLUDED."module",
    "description" = EXCLUDED."description";

-- Super Admin keeps every permission, including permissions added later.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."code" = 'SUPER_ADMIN'
  AND permission."code" LIKE 'visits.%'
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- Organization admins run the reception desk and every gate operation.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."code" = 'ORG_ADMIN'
  AND permission."code" LIKE 'visits.%'
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- Hosts: view their visits, decide requests, run meetings and ask for time.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."code" = 'EMPLOYEE'
  AND permission."code" IN (
      'visits.view', 'visits.approve', 'visits.reject', 'visits.scan',
      'visits.meeting.start', 'visits.meeting.complete',
      'visits.extension.request', 'visits.access.request',
      'visits.pass.print'
  )
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- HODs approve department access and department time extensions.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."code" = 'HOD'
  AND permission."code" IN (
      'visits.view', 'visits.department.view', 'visits.scan',
      'visits.access.approve', 'visits.extension.approve',
      'visits.extension.reject', 'visits.approve', 'visits.reject',
      'visits.pass.print'
  )
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- Main gate guards register, check in, scan and check out visitors.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."code" = 'MAIN_GATE_GUARD'
  AND permission."code" IN (
      'visits.view', 'visits.create', 'visits.checkin', 'visits.scan',
      'visits.checkout', 'visits.pass.print', 'visits.extension.approve',
      'visits.extension.reject'
  )
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- Department guards work only inside their assigned department gate.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."code" = 'DEPARTMENT_GUARD'
  AND permission."code" IN (
      'visits.view', 'visits.department.view', 'visits.department.entry',
      'visits.department.exit', 'visits.scan', 'visits.pass.print',
      'visits.extension.approve', 'visits.extension.reject'
  )
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

-- Auditors see the register without changing it.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT role."id", permission."id"
FROM "roles" AS role
CROSS JOIN "permissions" AS permission
WHERE role."code" = 'AUDITOR'
  AND permission."code" IN ('visits.view', 'visits.department.view')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
