DELETE FROM "user_role_assignments"
WHERE "role_id" IN (
    SELECT "id"
    FROM "roles"
    WHERE "code" IN ('MAIN_GATE_GUARD', 'DEPARTMENT_GUARD')
);

DELETE FROM "role_permissions"
WHERE "role_id" IN (
    SELECT "id"
    FROM "roles"
    WHERE "code" IN ('MAIN_GATE_GUARD', 'DEPARTMENT_GUARD')
);

DELETE FROM "roles"
WHERE "code" IN ('MAIN_GATE_GUARD', 'DEPARTMENT_GUARD');
