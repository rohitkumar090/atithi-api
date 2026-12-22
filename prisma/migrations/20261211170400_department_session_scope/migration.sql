WITH ranked_open_sessions AS (
    SELECT
        "id",
        ROW_NUMBER() OVER (
            PARTITION BY "visit_id", "department_id"
            ORDER BY "arrived_at" DESC, "id" DESC
        ) AS "session_rank"
    FROM "visit_sessions"
    WHERE "status" IN ('ARRIVED', 'IN_PROGRESS')
)
UPDATE "visit_sessions" AS session
SET
    "status" = 'COMPLETED',
    "completed_at" = COALESCE(session."completed_at", CURRENT_TIMESTAMP),
    "updated_at" = CURRENT_TIMESTAMP
FROM ranked_open_sessions AS ranked
WHERE session."id" = ranked."id"
  AND ranked."session_rank" > 1;

DROP INDEX IF EXISTS "visit_sessions_one_open_per_visit_location_idx";

CREATE UNIQUE INDEX "visit_sessions_one_open_per_visit_department_idx"
    ON "visit_sessions"("visit_id", "department_id")
    WHERE "status" IN ('ARRIVED', 'IN_PROGRESS');
