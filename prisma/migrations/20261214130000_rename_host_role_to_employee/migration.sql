INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT employee_role."id", host_permission."permission_id"
FROM "roles" AS host_role
JOIN "roles" AS employee_role
  ON employee_role."organization_id" = host_role."organization_id"
 AND employee_role."code" = 'EMPLOYEE'
JOIN "role_permissions" AS host_permission
  ON host_permission."role_id" = host_role."id"
WHERE host_role."code" = 'HOST_EMPLOYEE'
ON CONFLICT ("role_id", "permission_id") DO NOTHING;

DELETE FROM "user_role_assignments" AS host_assignment
USING "roles" AS host_role, "roles" AS employee_role
WHERE host_assignment."role_id" = host_role."id"
  AND host_role."code" = 'HOST_EMPLOYEE'
  AND employee_role."organization_id" = host_role."organization_id"
  AND employee_role."code" = 'EMPLOYEE'
  AND EXISTS (
      SELECT 1
      FROM "user_role_assignments" AS employee_assignment
      WHERE employee_assignment."user_id" = host_assignment."user_id"
        AND employee_assignment."role_id" = employee_role."id"
        AND employee_assignment."scope_key" = host_assignment."scope_key"
  );

UPDATE "user_role_assignments" AS host_assignment
SET "role_id" = employee_role."id"
FROM "roles" AS host_role, "roles" AS employee_role
WHERE host_assignment."role_id" = host_role."id"
  AND host_role."code" = 'HOST_EMPLOYEE'
  AND employee_role."organization_id" = host_role."organization_id"
  AND employee_role."code" = 'EMPLOYEE';

DELETE FROM "roles" AS host_role
USING "roles" AS employee_role
WHERE host_role."code" = 'HOST_EMPLOYEE'
  AND employee_role."organization_id" = host_role."organization_id"
  AND employee_role."code" = 'EMPLOYEE';

UPDATE "roles"
SET "code" = 'EMPLOYEE',
    "name" = 'Employee',
    "description" = 'Internal employee'
WHERE "code" = 'HOST_EMPLOYEE';
