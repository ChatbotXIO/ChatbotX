-- Index for finding the ad touch an outcome is credited to: the newest ad touch of a contact inbox in a
-- time range. CREATE INDEX CONCURRENTLY cannot run in a transaction, so this file runs unwrapped and is
-- re-runnable. A build that failed midway leaves an INVALID index that IF NOT EXISTS would skip, so it
-- is dropped first; a valid one is kept.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"ContactReferralEvent_attribution_touch_idx"') AND NOT indisvalid) THEN
    DROP INDEX "ContactReferralEvent_attribution_touch_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContactReferralEvent_attribution_touch_idx" ON "ContactReferralEvent" ("workspaceId","contactInboxId","occurredAt" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "type" = 'ad';
