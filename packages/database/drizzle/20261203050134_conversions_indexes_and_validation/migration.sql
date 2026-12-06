-- Indexes of the existing tables and the validation of the constraints added NOT VALID to existing
-- tables by the conversions_*_columns migrations. CREATE INDEX CONCURRENTLY cannot run in a
-- transaction, so this file runs unwrapped and every statement is re-runnable: a build that
-- failed midway leaves an INVALID index that IF NOT EXISTS would skip, so each build is preceded
-- by a guard that drops it first. A concurrent build takes no lock that blocks writers but waits
-- for older transactions, so no lock_timeout is set around it; VALIDATE CONSTRAINT takes SHARE
-- UPDATE EXCLUSIVE, which blocks neither reads nor writes.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"AdsConversionEvent_terminal_updatedAt_idx"') AND NOT indisvalid) THEN
    DROP INDEX "AdsConversionEvent_terminal_updatedAt_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdsConversionEvent_terminal_updatedAt_idx" ON "AdsConversionEvent" ("updatedAt","id") WHERE "capiStatus" NOT IN ('pending', 'sending');--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"AdsConversionEvent_pending_workspaceId_occurredAt_id_idx"') AND NOT indisvalid) THEN
    DROP INDEX "AdsConversionEvent_pending_workspaceId_occurredAt_id_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdsConversionEvent_pending_workspaceId_occurredAt_id_idx" ON "AdsConversionEvent" ("workspaceId","occurredAt" DESC,"id" DESC) WHERE "capiStatus" IN ('pending', 'sending');--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"AdsConversionEvent_sending_claimedAt_idx"') AND NOT indisvalid) THEN
    DROP INDEX "AdsConversionEvent_sending_claimedAt_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdsConversionEvent_sending_claimedAt_idx" ON "AdsConversionEvent" ("claimedAt") WHERE "capiStatus" = 'sending';--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_contactId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_contactId_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_contactId_idx" ON "MetaCapiEvent" ("contactId") WHERE "contactId" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_storeOrderId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_storeOrderId_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_storeOrderId_idx" ON "MetaCapiEvent" ("storeOrderId") WHERE "storeOrderId" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"AdsConversionEvent_storeOrderId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "AdsConversionEvent_storeOrderId_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdsConversionEvent_storeOrderId_idx" ON "AdsConversionEvent" ("storeOrderId") WHERE "storeOrderId" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"AdsConversionRule_createdById_idx"') AND NOT indisvalid) THEN
    DROP INDEX "AdsConversionRule_createdById_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdsConversionRule_createdById_idx" ON "AdsConversionRule" ("createdById") WHERE "createdById" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"AdsConversionRule_updatedById_idx"') AND NOT indisvalid) THEN
    DROP INDEX "AdsConversionRule_updatedById_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdsConversionRule_updatedById_idx" ON "AdsConversionRule" ("updatedById") WHERE "updatedById" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"ContactReferralEvent_workspaceId_provider_adCustomer_idx"') AND NOT indisvalid) THEN
    DROP INDEX "ContactReferralEvent_workspaceId_provider_adCustomer_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContactReferralEvent_workspaceId_provider_adCustomer_idx" ON "ContactReferralEvent" ("workspaceId","provider","occurredAt","contactInboxId") WHERE "type" = 'ad';--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"GoogleAdsConversionEvent_workspaceId_occurredAt_id_idx"') AND NOT indisvalid) THEN
    DROP INDEX "GoogleAdsConversionEvent_workspaceId_occurredAt_id_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "GoogleAdsConversionEvent_workspaceId_occurredAt_id_idx" ON "GoogleAdsConversionEvent" ("workspaceId","occurredAt" DESC,"id" DESC);--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Import_conversionEvents_active_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Import_conversionEvents_active_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "Import_conversionEvents_active_idx" ON "Import" ("workspaceId","inboxId") WHERE "type" = 'conversionEvents' AND "status" IN ('pending', 'processing') AND COALESCE("meta"->>'dryRun', 'false') <> 'true';--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"IntegrationInstagram_capiSettingsUpdatedById_idx"') AND NOT indisvalid) THEN
    DROP INDEX "IntegrationInstagram_capiSettingsUpdatedById_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "IntegrationInstagram_capiSettingsUpdatedById_idx" ON "IntegrationInstagram" ("capiSettingsUpdatedById") WHERE "capiSettingsUpdatedById" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"IntegrationMessenger_capiSettingsUpdatedById_idx"') AND NOT indisvalid) THEN
    DROP INDEX "IntegrationMessenger_capiSettingsUpdatedById_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "IntegrationMessenger_capiSettingsUpdatedById_idx" ON "IntegrationMessenger" ("capiSettingsUpdatedById") WHERE "capiSettingsUpdatedById" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"IntegrationWhatsapp_capiSettingsUpdatedById_idx"') AND NOT indisvalid) THEN
    DROP INDEX "IntegrationWhatsapp_capiSettingsUpdatedById_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "IntegrationWhatsapp_capiSettingsUpdatedById_idx" ON "IntegrationWhatsapp" ("capiSettingsUpdatedById") WHERE "capiSettingsUpdatedById" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_importId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_importId_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_importId_idx" ON "MetaCapiEvent" ("importId") WHERE "importId" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_resendOfEventId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_resendOfEventId_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_resendOfEventId_idx" ON "MetaCapiEvent" ("resendOfEventId") WHERE "resendOfEventId" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_terminal_updatedAt_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_terminal_updatedAt_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_terminal_updatedAt_idx" ON "MetaCapiEvent" ("updatedAt","id") WHERE "capiStatus" NOT IN ('pending', 'sending');--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx" ON "MetaCapiEvent" ("workspaceId","occurredAt" DESC,"id" DESC) WHERE "capiStatus" IN ('pending', 'sending');--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" VALIDATE CONSTRAINT "IntegrationInstagram_capiSettingsUpdatedById_User_id_fkey";--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" VALIDATE CONSTRAINT "IntegrationMessenger_capiSettingsUpdatedById_User_id_fkey";--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" VALIDATE CONSTRAINT "IntegrationWhatsapp_capiSettingsUpdatedById_User_id_fkey";--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_importId_Import_id_fkey";--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_resendOfEventId_MetaCapiEvent_id_fkey";--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_contactId_Contact_id_fkey";--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_storeOrderId_Order_id_fkey";--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_offline_contactInbox_check";--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_offline_identity_check";--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_importId_source_check";--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_source_check";--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" VALIDATE CONSTRAINT "AdsConversionEvent_storeOrderId_Order_id_fkey";--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" VALIDATE CONSTRAINT "AdsConversionEvent_sending_requires_claim_check";--> statement-breakpoint
ALTER TABLE "AdsConversionRule" VALIDATE CONSTRAINT "AdsConversionRule_createdById_User_id_fkey";--> statement-breakpoint
ALTER TABLE "AdsConversionRule" VALIDATE CONSTRAINT "AdsConversionRule_updatedById_User_id_fkey";--> statement-breakpoint
ALTER TABLE "AdsConversionRule" VALIDATE CONSTRAINT "AdsConversionRule_value_fixed_check";--> statement-breakpoint
ALTER TABLE "AdsConversionRule" VALIDATE CONSTRAINT "AdsConversionRule_currency_valueSource_check";--> statement-breakpoint
ALTER TABLE "AdsConversionRule" VALIDATE CONSTRAINT "AdsConversionRule_value_nonnegative_check";--> statement-breakpoint
ALTER TABLE "Import" VALIDATE CONSTRAINT "Import_conversionEvents_inboxId_check";