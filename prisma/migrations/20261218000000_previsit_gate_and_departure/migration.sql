ALTER TABLE "visits"
    ALTER COLUMN "expected_departure_at" DROP NOT NULL;

ALTER TABLE "pre_visit_invitations"
    DROP COLUMN "expected_departure_at";
