-- The OTP is stored as a scrypt hash (`scrypt$salt$hash`), which is longer
-- than a plain SHA-256 digest.
ALTER TABLE "contact_verifications"
    ALTER COLUMN "otp_hash" TYPE VARCHAR(255);
