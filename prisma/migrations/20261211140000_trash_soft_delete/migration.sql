-- Soft delete support for the Trash module.
ALTER TABLE "departments"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "deleted_by" UUID;
ALTER TABLE "buildings"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "deleted_by" UUID;
ALTER TABLE "floors"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "deleted_by" UUID;
ALTER TABLE "location_types"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "deleted_by" UUID;
ALTER TABLE "locations"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "deleted_by" UUID;
ALTER TABLE "users"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "deleted_by" UUID;
ALTER TABLE "roles"
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "deleted_by" UUID;

CREATE INDEX "departments_deleted_at_idx" ON "departments"("deleted_at");
CREATE INDEX "buildings_deleted_at_idx" ON "buildings"("deleted_at");
CREATE INDEX "floors_deleted_at_idx" ON "floors"("deleted_at");
CREATE INDEX "location_types_deleted_at_idx" ON "location_types"("deleted_at");
CREATE INDEX "locations_deleted_at_idx" ON "locations"("deleted_at");
CREATE INDEX "users_deleted_at_idx" ON "users"("deleted_at");
CREATE INDEX "roles_deleted_at_idx" ON "roles"("deleted_at");
