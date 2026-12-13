-- Validates the provider check replaced NOT VALID by the previous migration.
-- VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE, which blocks neither reads
-- nor writes while it scans the table.
ALTER TABLE "ContactReferralEvent" VALIDATE CONSTRAINT "ContactReferralEvent_provider_check";
