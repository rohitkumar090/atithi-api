CREATE TABLE "designations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "designations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "designations_organization_id_name_key"
ON "designations"("organization_id", "name");

CREATE INDEX "designations_organization_id_idx"
ON "designations"("organization_id");

ALTER TABLE "designations"
ADD CONSTRAINT "designations_organization_id_fkey"
FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;
