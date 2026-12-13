-- TikTok Click-to-Message ad touches join the ad touch log (provider 'tiktok').
-- The check is replaced NOT VALID: a brief lock and no scan of the table. The
-- next migration validates it on its own, outside this transaction.
ALTER TABLE "ContactReferralEvent" DROP CONSTRAINT "ContactReferralEvent_provider_check";--> statement-breakpoint
ALTER TABLE "ContactReferralEvent" ADD CONSTRAINT "ContactReferralEvent_provider_check" CHECK ("provider" IS NULL OR "provider" IN ('meta', 'google', 'tiktok')) NOT VALID;
