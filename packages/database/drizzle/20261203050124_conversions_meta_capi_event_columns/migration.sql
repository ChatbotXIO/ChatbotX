-- Additive changes to MetaCapiEvent, in their own short transaction so the locks are held for
-- as little time as possible. The only other existing table it references is Import (not busy); the
-- keys to the busy Contact and Order tables are in the next migration and in 050127, so MetaCapiEvent's
-- lock is never held while Contact or Order is waited for. The lock_timeout makes a busy table fail
-- the migration instead of queueing writers. Columns are nullable or carry a constant default (no
-- rewrite). Foreign keys and checks are added NOT VALID here and validated in the last migration of
-- this series, under a lock that blocks neither reads nor writes.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN "importId" bigint;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN "importRow" integer;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN "resendOfEventId" bigint;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN "datasetId" text;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN "requestHash" text;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN "contents" jsonb;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN "contactId" bigint;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN "storeOrderId" bigint;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN "sendStartedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ALTER COLUMN "contactInboxId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_importId_Import_id_fkey" FOREIGN KEY ("importId") REFERENCES "Import"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_resendOfEventId_MetaCapiEvent_id_fkey" FOREIGN KEY ("resendOfEventId") REFERENCES "MetaCapiEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_offline_contactInbox_check" CHECK (("source" = 'offline') = ("contactInboxId" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_offline_identity_check" CHECK ("source" <> 'offline' OR ("actionSource" = 'physical_store' AND (CASE WHEN jsonb_typeof("userData"->'em') = 'array' THEN jsonb_array_length("userData"->'em') ELSE 0 END > 0 OR CASE WHEN jsonb_typeof("userData"->'ph') = 'array' THEN jsonb_array_length("userData"->'ph') ELSE 0 END > 0))) NOT VALID;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_importId_source_check" CHECK ("importId" IS NULL OR "source" IN ('import', 'offline')) NOT VALID;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" DROP CONSTRAINT "MetaCapiEvent_source_check";--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_source_check" CHECK ("source" IN ('flowStep', 'triggerAction', 'manualTest', 'manual', 'import', 'offline')) NOT VALID;