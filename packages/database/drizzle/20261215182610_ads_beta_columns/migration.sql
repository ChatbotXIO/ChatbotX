-- Nullable columns without a default: metadata-only, no table rewrite. lock_timeout bounds the wait for each table.
-- IF NOT EXISTS: databases that ran an earlier, split version of this change already have them.
-- `facebookUserId` is filled for existing rows by `pnpm --filter worker backfill:meta-ads-facebook-user-id`.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "ConnectSession" ADD COLUMN IF NOT EXISTS "requestContext" jsonb;--> statement-breakpoint
ALTER TABLE "Tenant" ADD COLUMN IF NOT EXISTS "hiddenFeatures" text[];--> statement-breakpoint
ALTER TABLE "IntegrationFacebookAds" ADD COLUMN IF NOT EXISTS "facebookUserId" text;--> statement-breakpoint
ALTER TABLE "MessagingAdsConnection" ADD COLUMN IF NOT EXISTS "facebookUserId" text;
