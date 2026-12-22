-- Database-level guards for the visit workflow. Two people cannot be inside the
-- same visit at the same time, and one visit cannot run two live meetings.

CREATE UNIQUE INDEX "visit_department_access_one_inside_per_visit_idx"
    ON "visit_department_access" ("visit_id")
    WHERE "status" = 'INSIDE';

CREATE UNIQUE INDEX "visit_meetings_one_active_per_visit_idx"
    ON "visit_meetings" ("visit_id")
    WHERE "status" = 'IN_PROGRESS';

CREATE INDEX "visits_active_status_idx"
    ON "visits" ("status", "checked_in_at")
    WHERE "status" IN ('CHECKED_IN', 'APPROVED');
