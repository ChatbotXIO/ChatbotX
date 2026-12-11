-- Period-only indexes for the deployment pool's 60-second period sums, which
-- read one period across every workspace. Both tables keep a row per
-- workspace and month, so the indexes are built CONCURRENTLY: this file runs
-- unwrapped and every statement is re-runnable. A failed CONCURRENTLY build
-- leaves an INVALID index that IF NOT EXISTS would skip, so it is dropped
-- first; the session lock_timeout bounds only that drop's wait and is reset
-- before the CONCURRENTLY builds, which must wait out long transactions.
SET lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"WorkspaceBotMessageUsage_periodStart_idx"') AND NOT indisvalid) THEN
    DROP INDEX "WorkspaceBotMessageUsage_periodStart_idx";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"WorkspaceMac_periodStart_idx"') AND NOT indisvalid) THEN
    DROP INDEX "WorkspaceMac_periodStart_idx";
  END IF;
END $$;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "WorkspaceBotMessageUsage_periodStart_idx" ON "WorkspaceBotMessageUsage" ("periodStart");--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "WorkspaceMac_periodStart_idx" ON "WorkspaceMac" ("periodStart");
