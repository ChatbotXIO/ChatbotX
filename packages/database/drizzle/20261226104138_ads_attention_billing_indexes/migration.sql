-- Partial indexes on "AdvertisingAd" (a PR 1 table that may already hold every synced ad) for the
-- inventory billing check after each pass. CREATE INDEX CONCURRENTLY cannot run in a transaction, so this
-- file runs unwrapped and is re-runnable: a build that failed midway leaves an INVALID index that IF NOT
-- EXISTS would skip, so it is dropped first; a valid one is kept.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"AdvertisingAd_meta_billing_hold_idx"') AND NOT indisvalid) THEN
    DROP INDEX "AdvertisingAd_meta_billing_hold_idx";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"AdvertisingAd_meta_billing_unknown_idx"') AND NOT indisvalid) THEN
    DROP INDEX "AdvertisingAd_meta_billing_unknown_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAd_meta_billing_hold_idx" ON "AdvertisingAd" ("advertisingAccountId") WHERE "network" = 'meta' AND "tombstonedAt" IS NULL AND "effectiveStatus" IN ('PENDING_BILLING_INFO');--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAd_meta_billing_unknown_idx" ON "AdvertisingAd" ("advertisingAccountId") WHERE "network" = 'meta' AND "tombstonedAt" IS NULL AND ("effectiveStatus" IS NULL OR "effectiveStatus" NOT IN ('ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'PENDING_REVIEW', 'IN_PROCESS', 'PREAPPROVED', 'DISAPPROVED', 'WITH_ISSUES', 'PENDING_BILLING_INFO', 'ARCHIVED', 'DELETED'));
