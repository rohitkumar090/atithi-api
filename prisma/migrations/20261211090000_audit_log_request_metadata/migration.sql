-- Add request metadata captured with every audit event.
ALTER TABLE "audit_logs"
    ADD COLUMN "ip_address" VARCHAR(64),
    ADD COLUMN "user_agent" VARCHAR(512);

-- CreateIndex
CREATE INDEX "audit_logs_occurred_at_idx" ON "audit_logs"("occurred_at");
