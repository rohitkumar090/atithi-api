DELETE FROM "audit_logs"
WHERE "entity_type" IN (
    'Visit',
    'VisitRequest',
    'VisitSession',
    'VisitAccessGrant',
    'VisitPass',
    'VisitPresencePeriod',
    'VisitEvent',
    'CheckpointScan'
)
OR "action" LIKE 'visit.%'
OR "action" LIKE 'visit_session.%'
OR "action" LIKE 'access.scan.%'
OR "action" LIKE 'access.grant.%'
OR "action" LIKE 'meeting.%'
OR "action" LIKE 'guard_assignment.%'
OR "action" LIKE 'approver_delegation.%'
OR "action" = 'security.scan.review';

DELETE FROM "role_permissions"
WHERE "permission_id" IN (
    SELECT "id"
    FROM "permissions"
    WHERE "code" LIKE 'visit.%'
       OR "code" LIKE 'visit_session.%'
       OR "code" IN ('access.scan', 'access.grant.view', 'access.grant.approve')
       OR "code" LIKE 'meeting.%'
       OR "code" LIKE 'guard_assignment.%'
       OR "code" LIKE 'approver_delegation.%'
       OR "code" = 'security.scan.review'
);

DELETE FROM "permissions"
WHERE "code" LIKE 'visit.%'
   OR "code" LIKE 'visit_session.%'
   OR "code" IN ('access.scan', 'access.grant.view', 'access.grant.approve')
   OR "code" LIKE 'meeting.%'
   OR "code" LIKE 'guard_assignment.%'
   OR "code" LIKE 'approver_delegation.%'
   OR "code" = 'security.scan.review';

DROP TABLE IF EXISTS "notifications" CASCADE;
DROP TABLE IF EXISTS "checkpoint_scans" CASCADE;
DROP TABLE IF EXISTS "visit_sessions" CASCADE;
DROP TABLE IF EXISTS "visit_events" CASCADE;
DROP TABLE IF EXISTS "visit_presence_periods" CASCADE;
DROP TABLE IF EXISTS "visit_passes" CASCADE;
DROP TABLE IF EXISTS "visit_access_grants" CASCADE;
DROP TABLE IF EXISTS "visits" CASCADE;
DROP TABLE IF EXISTS "visit_requests" CASCADE;
DROP TABLE IF EXISTS "guard_post_assignments" CASCADE;
DROP TABLE IF EXISTS "approver_delegations" CASCADE;
DROP TABLE IF EXISTS "department_approvers" CASCADE;

DROP TYPE IF EXISTS "VisitSessionStatus";
DROP TYPE IF EXISTS "VisitEmailStatus";
DROP TYPE IF EXISTS "VisitStatus";
DROP TYPE IF EXISTS "VisitRequestStatus";

DROP INDEX IF EXISTS "employee_profiles_department_id_host_available_idx";
ALTER TABLE "employee_profiles"
    DROP COLUMN IF EXISTS "host_available",
    DROP COLUMN IF EXISTS "contact_preferences";

ALTER TABLE "locations"
    DROP COLUMN IF EXISTS "is_checkpoint",
    DROP COLUMN IF EXISTS "is_visit_destination",
    DROP COLUMN IF EXISTS "is_restricted",
    DROP COLUMN IF EXISTS "requires_department_approval";
