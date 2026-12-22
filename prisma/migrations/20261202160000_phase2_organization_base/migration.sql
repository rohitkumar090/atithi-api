CREATE TYPE "RoleScopeType" AS ENUM ('GLOBAL', 'DEPARTMENT', 'LOCATION');

ALTER TABLE "organizations"
ADD COLUMN "address" VARCHAR(500),
ADD COLUMN "default_policies" JSONB;

ALTER TABLE "employee_profiles"
ADD COLUMN "department_id" UUID,
ADD COLUMN "host_available" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "contact_preferences" JSONB;

ALTER TABLE "user_role_assignments"
ADD COLUMN "scope_type" "RoleScopeType" NOT NULL DEFAULT 'GLOBAL',
ADD COLUMN "scope_key" VARCHAR(100) NOT NULL DEFAULT 'GLOBAL',
ADD COLUMN "department_id" UUID,
ADD COLUMN "location_id" UUID;

DROP INDEX "user_role_assignments_user_id_role_id_key";
CREATE UNIQUE INDEX "user_role_assignments_user_id_role_id_scope_key_key"
ON "user_role_assignments"("user_id", "role_id", "scope_key");
CREATE INDEX "user_role_assignments_user_id_scope_type_is_active_idx"
ON "user_role_assignments"("user_id", "scope_type", "is_active");
CREATE INDEX "user_role_assignments_department_id_location_id_idx"
ON "user_role_assignments"("department_id", "location_id");

CREATE TABLE "departments" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(180) NOT NULL,
    "description" TEXT,
    "head_user_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "buildings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(180) NOT NULL,
    "address" VARCHAR(500),
    "description" TEXT,
    "incharge_user_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "buildings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "building_departments" (
    "building_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "building_departments_pkey" PRIMARY KEY ("building_id", "department_id")
);

CREATE TABLE "floors" (
    "id" UUID NOT NULL,
    "building_id" UUID NOT NULL,
    "department_id" UUID,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "floor_number" VARCHAR(30) NOT NULL,
    "description" TEXT,
    "incharge_user_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "floors_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "location_types" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "location_types_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "locations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "building_id" UUID,
    "floor_id" UUID,
    "department_id" UUID,
    "parent_location_id" UUID,
    "location_type_id" UUID,
    "code" VARCHAR(60) NOT NULL,
    "name" VARCHAR(180) NOT NULL,
    "description" TEXT,
    "incharge_user_id" UUID,
    "is_checkpoint" BOOLEAN NOT NULL DEFAULT false,
    "is_visit_destination" BOOLEAN NOT NULL DEFAULT false,
    "is_receiving_point" BOOLEAN NOT NULL DEFAULT false,
    "is_stay_location" BOOLEAN NOT NULL DEFAULT false,
    "is_restricted" BOOLEAN NOT NULL DEFAULT false,
    "requires_department_approval" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "locations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "department_approvers" (
    "id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" VARCHAR(40) NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effective_to" TIMESTAMPTZ(6),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "assigned_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "department_approvers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "department_approvers_role_check"
      CHECK ("role" IN ('HOD', 'APPROVER'))
);

CREATE TABLE "approver_delegations" (
    "id" UUID NOT NULL,
    "delegator_user_id" UUID NOT NULL,
    "delegate_user_id" UUID NOT NULL,
    "department_id" UUID,
    "location_id" UUID,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "approver_delegations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "approver_delegations_valid_window_check" CHECK ("ends_at" > "starts_at"),
    CONSTRAINT "approver_delegations_distinct_users_check" CHECK ("delegator_user_id" <> "delegate_user_id")
);

CREATE TABLE "guard_post_assignments" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "shift_label" VARCHAR(80) NOT NULL,
    "shift_start" TIME(6) NOT NULL,
    "shift_end" TIME(6) NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "assigned_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "guard_post_assignments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "guard_post_assignments_valid_window_check"
      CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from")
);

CREATE UNIQUE INDEX "departments_organization_id_code_key" ON "departments"("organization_id", "code");
CREATE INDEX "departments_organization_id_is_active_idx" ON "departments"("organization_id", "is_active");
CREATE UNIQUE INDEX "buildings_organization_id_code_key" ON "buildings"("organization_id", "code");
CREATE INDEX "buildings_organization_id_is_active_idx" ON "buildings"("organization_id", "is_active");
CREATE INDEX "building_departments_department_id_building_id_idx" ON "building_departments"("department_id", "building_id");
CREATE UNIQUE INDEX "floors_building_id_code_key" ON "floors"("building_id", "code");
CREATE INDEX "floors_building_id_is_active_idx" ON "floors"("building_id", "is_active");
CREATE INDEX "floors_department_id_building_id_idx" ON "floors"("department_id", "building_id");
CREATE UNIQUE INDEX "location_types_organization_id_code_key" ON "location_types"("organization_id", "code");
CREATE INDEX "location_types_organization_id_is_active_idx" ON "location_types"("organization_id", "is_active");
CREATE UNIQUE INDEX "locations_organization_id_code_key" ON "locations"("organization_id", "code");
CREATE INDEX "locations_organization_id_is_active_idx" ON "locations"("organization_id", "is_active");
CREATE INDEX "locations_building_id_floor_id_department_id_idx" ON "locations"("building_id", "floor_id", "department_id");
CREATE INDEX "locations_location_type_id_is_active_idx" ON "locations"("location_type_id", "is_active");
CREATE INDEX "locations_parent_location_id_idx" ON "locations"("parent_location_id");
CREATE INDEX "department_approvers_department_id_is_active_effective_from_effective_to_idx"
ON "department_approvers"("department_id", "is_active", "effective_from", "effective_to");
CREATE INDEX "department_approvers_user_id_is_active_idx" ON "department_approvers"("user_id", "is_active");
CREATE INDEX "approver_delegations_delegator_user_id_is_active_starts_at_ends_at_idx"
ON "approver_delegations"("delegator_user_id", "is_active", "starts_at", "ends_at");
CREATE INDEX "approver_delegations_delegate_user_id_is_active_starts_at_ends_at_idx"
ON "approver_delegations"("delegate_user_id", "is_active", "starts_at", "ends_at");
CREATE INDEX "guard_post_assignments_user_id_is_active_effective_from_effective_to_idx"
ON "guard_post_assignments"("user_id", "is_active", "effective_from", "effective_to");
CREATE INDEX "guard_post_assignments_location_id_is_active_effective_from_effective_to_idx"
ON "guard_post_assignments"("location_id", "is_active", "effective_from", "effective_to");

ALTER TABLE "user_role_assignments"
ADD CONSTRAINT "user_role_assignments_scope_shape_check" CHECK (
  ("scope_type" = 'GLOBAL' AND "scope_key" = 'GLOBAL'
    AND "department_id" IS NULL AND "location_id" IS NULL)
  OR ("scope_type" = 'DEPARTMENT' AND "department_id" IS NOT NULL
    AND "scope_key" = 'DEPARTMENT:' || "department_id"::text
    AND "location_id" IS NULL)
  OR ("scope_type" = 'LOCATION' AND "location_id" IS NOT NULL
    AND "scope_key" = 'LOCATION:' || "location_id"::text
    AND "department_id" IS NULL)
);

ALTER TABLE "employee_profiles" ADD CONSTRAINT "employee_profiles_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "departments" ADD CONSTRAINT "departments_organization_id_fkey"
FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "departments" ADD CONSTRAINT "departments_head_user_id_fkey"
FOREIGN KEY ("head_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "buildings" ADD CONSTRAINT "buildings_organization_id_fkey"
FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "buildings" ADD CONSTRAINT "buildings_incharge_user_id_fkey"
FOREIGN KEY ("incharge_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "building_departments" ADD CONSTRAINT "building_departments_building_id_fkey"
FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "building_departments" ADD CONSTRAINT "building_departments_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "floors" ADD CONSTRAINT "floors_building_id_fkey"
FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "floors" ADD CONSTRAINT "floors_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "floors" ADD CONSTRAINT "floors_incharge_user_id_fkey"
FOREIGN KEY ("incharge_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "location_types" ADD CONSTRAINT "location_types_organization_id_fkey"
FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "locations" ADD CONSTRAINT "locations_organization_id_fkey"
FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "locations" ADD CONSTRAINT "locations_building_id_fkey"
FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "locations" ADD CONSTRAINT "locations_floor_id_fkey"
FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "locations" ADD CONSTRAINT "locations_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "locations" ADD CONSTRAINT "locations_parent_location_id_fkey"
FOREIGN KEY ("parent_location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "locations" ADD CONSTRAINT "locations_location_type_id_fkey"
FOREIGN KEY ("location_type_id") REFERENCES "location_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "locations" ADD CONSTRAINT "locations_incharge_user_id_fkey"
FOREIGN KEY ("incharge_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "department_approvers" ADD CONSTRAINT "department_approvers_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "department_approvers" ADD CONSTRAINT "department_approvers_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "department_approvers" ADD CONSTRAINT "department_approvers_assigned_by_fkey"
FOREIGN KEY ("assigned_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "approver_delegations" ADD CONSTRAINT "approver_delegations_delegator_user_id_fkey"
FOREIGN KEY ("delegator_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "approver_delegations" ADD CONSTRAINT "approver_delegations_delegate_user_id_fkey"
FOREIGN KEY ("delegate_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "approver_delegations" ADD CONSTRAINT "approver_delegations_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "approver_delegations" ADD CONSTRAINT "approver_delegations_location_id_fkey"
FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "approver_delegations" ADD CONSTRAINT "approver_delegations_created_by_fkey"
FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guard_post_assignments" ADD CONSTRAINT "guard_post_assignments_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guard_post_assignments" ADD CONSTRAINT "guard_post_assignments_location_id_fkey"
FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "guard_post_assignments" ADD CONSTRAINT "guard_post_assignments_assigned_by_fkey"
FOREIGN KEY ("assigned_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_department_id_fkey"
FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_role_assignments" ADD CONSTRAINT "user_role_assignments_location_id_fkey"
FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
