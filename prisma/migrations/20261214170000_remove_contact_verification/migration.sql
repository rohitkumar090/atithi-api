DROP TABLE IF EXISTS "contact_verifications";

ALTER TABLE "visits"
    DROP COLUMN IF EXISTS "email_verification_id",
    DROP COLUMN IF EXISTS "phone_verification_id";

DROP TYPE IF EXISTS "VisitContactChannel";
