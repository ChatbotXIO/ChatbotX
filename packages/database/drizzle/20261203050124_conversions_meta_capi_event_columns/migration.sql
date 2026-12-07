-- Additive changes to MetaCapiEvent and the foreign keys to Contact, in one short transaction. The Contact
-- keys come last, so busy Contact is locked only until the commit that follows; the key to Order is in the
-- Order migration (050128). Columns are nullable or carry a constant default (no rewrite). Foreign keys and checks of
-- MetaCapiEvent are added NOT VALID here and validated in the last migration of this series, under a lock
-- that blocks neither reads nor writes; the key of the new, empty ContactConversion is valid at once.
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
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_source_check" CHECK ("source" IN ('flowStep', 'triggerAction', 'manualTest', 'manual', 'import', 'offline')) NOT VALID;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "ContactConversion" ADD CONSTRAINT "ContactConversion_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
