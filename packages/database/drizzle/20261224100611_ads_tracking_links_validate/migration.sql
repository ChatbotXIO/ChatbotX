-- Validates the ContactReferralEvent CHECKs ads_tracking_links widened NOT VALID (new ad networks
-- zalo, line, telegram; click id types wbraid, fbclid, ttclid). A separate migration so the
-- validation scan of the large table runs under SHARE UPDATE EXCLUSIVE, which blocks neither reads
-- nor writes, instead of the ACCESS EXCLUSIVE lock the ADD CONSTRAINT took. Both constraints in one
-- ALTER TABLE: one lock acquisition for both. Re-runnable.
ALTER TABLE "ContactReferralEvent" VALIDATE CONSTRAINT "ContactReferralEvent_provider_check", VALIDATE CONSTRAINT "ContactReferralEvent_clickIdType_check";
