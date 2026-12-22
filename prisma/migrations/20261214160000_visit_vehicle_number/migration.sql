-- Two and four wheeler arrivals record the vehicle registration number.
ALTER TABLE "visits"
    ADD COLUMN IF NOT EXISTS "vehicle_number" VARCHAR(20);
