CREATE TYPE "VisitType" AS ENUM ('ORDINARY', 'LONG');

ALTER TABLE "visits"
    ADD COLUMN "visit_type" "VisitType" NOT NULL DEFAULT 'ORDINARY',
    ADD COLUMN "stay_start_at" TIMESTAMPTZ(6),
    ADD COLUMN "stay_end_at" TIMESTAMPTZ(6),
    ADD COLUMN "stay_location_id" UUID;

CREATE INDEX "visits_stay_location_id_idx"
    ON "visits"("stay_location_id");

ALTER TABLE "visits"
    ADD CONSTRAINT "visits_stay_location_id_fkey"
    FOREIGN KEY ("stay_location_id")
    REFERENCES "locations"("id")
    ON DELETE SET NULL
    ON UPDATE CASCADE;
