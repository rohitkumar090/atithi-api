ALTER TYPE "VisitType" ADD VALUE 'SHORT';

ALTER TABLE "visits"
    ADD COLUMN "short_visit_data" JSONB;
