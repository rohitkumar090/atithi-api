-- Records whether the OTP actually left the system. When it did not (no
-- provider, or a send failure), the guard verifies the contact on site.
ALTER TABLE "contact_verifications"
    ADD COLUMN "delivered" BOOLEAN NOT NULL DEFAULT FALSE;
