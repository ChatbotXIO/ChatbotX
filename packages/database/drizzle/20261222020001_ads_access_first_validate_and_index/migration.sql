-- Validates the constraints ads_access_first added NOT VALID and builds the per-workspace unique index
-- of the creator partnership ad idempotency key. CREATE INDEX CONCURRENTLY cannot run in a transaction,
-- so this file runs unwrapped (statement by statement) and every statement is re-runnable. VALIDATE
-- CONSTRAINT takes SHARE UPDATE EXCLUSIVE, which blocks neither reads nor writes. A build that failed
-- midway leaves an INVALID index that IF NOT EXISTS would skip, so it is dropped first; a valid one is kept.
ALTER TABLE "MessagingAdOperation" VALIDATE CONSTRAINT "MessagingAdOperation_kind_input_check";--> statement-breakpoint
ALTER TABLE "ConnectSession" VALIDATE CONSTRAINT "ConnectSession_purpose_check";--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MessagingAdOperation_workspaceId_idempotencyKey_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MessagingAdOperation_workspaceId_idempotencyKey_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "MessagingAdOperation_workspaceId_idempotencyKey_idx" ON "MessagingAdOperation" ("workspaceId","idempotencyKey") WHERE "idempotencyKey" IS NOT NULL;
