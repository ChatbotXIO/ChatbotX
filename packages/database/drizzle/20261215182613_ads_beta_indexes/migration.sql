-- Indexes for the "does another connection of this Facebook user still need the ads permissions" lookup.
-- Built CONCURRENTLY, so this file runs unwrapped and every statement is re-runnable: a failed CONCURRENTLY build leaves
-- an INVALID index that IF NOT EXISTS would skip, so it is dropped first. The lock_timeout bounds only that drop and is
-- reset before the builds, which must wait out long transactions.
SET lock_timeout = '5s';--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"FacebookMarketingMessagesAuth_facebookUserId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "FacebookMarketingMessagesAuth_facebookUserId_idx";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"IntegrationFacebookAds_facebookUserId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "IntegrationFacebookAds_facebookUserId_idx";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"IntegrationMessenger_userInfoUserId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "IntegrationMessenger_userInfoUserId_idx";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MessagingAdsConnection_facebookUserId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MessagingAdsConnection_facebookUserId_idx";
  END IF;
END $$;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "FacebookMarketingMessagesAuth_facebookUserId_idx" ON "FacebookMarketingMessagesAuth" ("facebookUserId") WHERE "facebookUserId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "IntegrationFacebookAds_facebookUserId_idx" ON "IntegrationFacebookAds" ("facebookUserId") WHERE "facebookUserId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "IntegrationMessenger_userInfoUserId_idx" ON "IntegrationMessenger" (("userInfo"->>'userId')) WHERE "userInfo" IS NOT NULL;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MessagingAdsConnection_facebookUserId_idx" ON "MessagingAdsConnection" ("facebookUserId") WHERE "facebookUserId" IS NOT NULL;
