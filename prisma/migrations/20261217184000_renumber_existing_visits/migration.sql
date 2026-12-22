BEGIN;

LOCK TABLE "visits" IN ACCESS EXCLUSIVE MODE;

CREATE TEMP TABLE "visit_number_reassignment" ON COMMIT DROP AS
WITH RECURSIVE ranked_visits AS (
    SELECT
        "id",
        ROW_NUMBER() OVER (ORDER BY "created_at", "id") AS sequence_value
    FROM "visits"
),
letter_steps (block_value, remaining_value, prefix) AS (
    SELECT blocks.block_value, blocks.block_value, ''::TEXT
    FROM (
        SELECT DISTINCT sequence_value / 1000 AS block_value
        FROM ranked_visits
    ) AS blocks

    UNION ALL

    SELECT
        block_value,
        (remaining_value / 26) - 1,
        CHR(65 + (remaining_value % 26)::INTEGER) || prefix
    FROM letter_steps
    WHERE remaining_value >= 0
),
prefixes AS (
    SELECT block_value, prefix
    FROM letter_steps
    WHERE remaining_value < 0
)
SELECT
    ranked_visits."id",
    prefixes.prefix || '-' ||
        LPAD((ranked_visits.sequence_value % 1000)::TEXT, 3, '0')
        AS new_visit_number,
    '~' || REPLACE(ranked_visits."id"::TEXT, '-', '')
        AS temporary_visit_number
FROM ranked_visits
JOIN prefixes
    ON prefixes.block_value = ranked_visits.sequence_value / 1000;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "visits" AS existing
        JOIN "visit_number_reassignment" AS staged
            ON existing."visit_number" = staged.temporary_visit_number
        WHERE existing."id" <> staged."id"
    ) THEN
        RAISE EXCEPTION 'Temporary visit number conflicts with an existing visit number';
    END IF;
END $$;

UPDATE "visits" AS visit
SET "visit_number" = staged.temporary_visit_number
FROM "visit_number_reassignment" AS staged
WHERE visit."id" = staged."id";

UPDATE "visits" AS visit
SET "visit_number" = staged.new_visit_number
FROM "visit_number_reassignment" AS staged
WHERE visit."id" = staged."id";

SELECT setval(
    'visit_number_sequence',
    (SELECT COUNT(*) + 1 FROM "visits"),
    false
);

COMMIT;
