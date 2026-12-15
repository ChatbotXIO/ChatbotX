-- Orders, ad signals and TikTok Events, in one migration (replaces nine
-- branch migrations that never reached main: bank transfer payment, Google
-- Ads order source, order message templates, TikTok Events tables, ad signals
-- and token check, TikTok ad touch provider and its validation, pending sweep
-- index, and a Tenant column that was added and dropped again).
--
-- The CONCURRENTLY index makes the runner apply this file statement by
-- statement, outside one transaction (scripts/run-migrations.mjs). So:
-- * every statement is re-runnable, and a database that already applied the
--   old migrations takes this one without error;
-- * VALIDATE CONSTRAINT runs on its own, holding SHARE UPDATE EXCLUSIVE
--   (reads and writes go on) instead of the lock of the ALTER before it.
ALTER TYPE "paymentMethod" ADD VALUE IF NOT EXISTS 'bankTransfer';--> statement-breakpoint
ALTER TYPE "googleAdsEventSource" ADD VALUE IF NOT EXISTS 'order';--> statement-breakpoint
ALTER TABLE "EcommerceSettings" ADD COLUMN IF NOT EXISTS "orderMessageTemplates" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "EcommerceSettings" ADD COLUMN IF NOT EXISTS "adSignals" jsonb DEFAULT '{"meta":true}' NOT NULL;--> statement-breakpoint
ALTER TABLE "Tenant" DROP COLUMN IF EXISTS "platformFeatures";--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "TiktokConversionEvent" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"orderId" bigint,
	"contactId" bigint,
	"eventId" text NOT NULL,
	"eventName" text NOT NULL,
	"value" numeric,
	"currency" text,
	"pixelCode" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sentAt" timestamp(6) with time zone,
	CONSTRAINT "TiktokConversionEvent_status_check" CHECK ("status" IN ('pending', 'sent', 'failed', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "TiktokEventsConnection" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"pixelCode" text NOT NULL,
	"accessToken" jsonb NOT NULL,
	"testEventCode" text,
	"sendAllOrders" boolean DEFAULT false NOT NULL,
	"connectedById" bigint,
	"orderPurchaseEnabled" boolean DEFAULT true NOT NULL,
	"tokenRefusedAt" timestamp(6) with time zone
);
--> statement-breakpoint
ALTER TABLE "TiktokEventsConnection" ADD COLUMN IF NOT EXISTS "orderPurchaseEnabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "TiktokEventsConnection" ADD COLUMN IF NOT EXISTS "tokenRefusedAt" timestamp(6) with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "TiktokConversionEvent_workspaceId_eventId_key" ON "TiktokConversionEvent" ("workspaceId","eventId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "TiktokConversionEvent_workspaceId_createdAt_id_idx" ON "TiktokConversionEvent" ("workspaceId","createdAt" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "TiktokConversionEvent_orderId_idx" ON "TiktokConversionEvent" ("orderId") WHERE "orderId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "TiktokConversionEvent_contactId_idx" ON "TiktokConversionEvent" ("contactId") WHERE "contactId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "TiktokConversionEvent_pending_updatedAt_idx" ON "TiktokConversionEvent" ("updatedAt") WHERE "status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "TiktokEventsConnection_workspaceId_key" ON "TiktokEventsConnection" ("workspaceId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "TiktokEventsConnection_connectedById_idx" ON "TiktokEventsConnection" ("connectedById") WHERE "connectedById" IS NOT NULL;--> statement-breakpoint
DO $$ BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TiktokConversionEvent_workspaceId_Workspace_id_fkey') THEN
		ALTER TABLE "TiktokConversionEvent" ADD CONSTRAINT "TiktokConversionEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TiktokConversionEvent_orderId_Order_id_fkey') THEN
		ALTER TABLE "TiktokConversionEvent" ADD CONSTRAINT "TiktokConversionEvent_orderId_Order_id_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TiktokConversionEvent_contactId_Contact_id_fkey') THEN
		ALTER TABLE "TiktokConversionEvent" ADD CONSTRAINT "TiktokConversionEvent_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TiktokEventsConnection_workspaceId_Workspace_id_fkey') THEN
		ALTER TABLE "TiktokEventsConnection" ADD CONSTRAINT "TiktokEventsConnection_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
	END IF;
	IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TiktokEventsConnection_connectedById_User_id_fkey') THEN
		ALTER TABLE "TiktokEventsConnection" ADD CONSTRAINT "TiktokEventsConnection_connectedById_User_id_fkey" FOREIGN KEY ("connectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
	END IF;
END $$;--> statement-breakpoint
-- TikTok Click-to-Message ad touches join the ad touch log (provider 'tiktok').
-- Replaced NOT VALID (a brief lock, no scan); skipped when already widened.
DO $$ BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_constraint
		WHERE conname = 'ContactReferralEvent_provider_check'
			AND pg_get_constraintdef(oid) LIKE '%tiktok%'
	) THEN
		ALTER TABLE "ContactReferralEvent"
			DROP CONSTRAINT IF EXISTS "ContactReferralEvent_provider_check",
			ADD CONSTRAINT "ContactReferralEvent_provider_check" CHECK ("provider" IS NULL OR "provider" IN ('meta', 'google', 'tiktok')) NOT VALID;
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "ContactReferralEvent" VALIDATE CONSTRAINT "ContactReferralEvent_provider_check";
