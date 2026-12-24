CREATE TABLE "AdsCostEntry" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"trackingLinkId" bigint NOT NULL,
	"fromDate" date NOT NULL,
	"toDate" date NOT NULL,
	"amountMinor" bigint NOT NULL,
	"currency" text NOT NULL,
	"createdById" bigint,
	CONSTRAINT "AdsCostEntry_dates_check" CHECK ("toDate" >= "fromDate"),
	CONSTRAINT "AdsCostEntry_amount_check" CHECK ("amountMinor" > 0),
	CONSTRAINT "AdsCostEntry_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "AdsTrackingLink" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"network" text NOT NULL,
	"name" text NOT NULL,
	"campaignName" text,
	"createdById" bigint,
	CONSTRAINT "AdsTrackingLink_network_check" CHECK ("network" IN ('zalo', 'line', 'telegram'))
);
--> statement-breakpoint
CREATE INDEX "AdsCostEntry_workspaceId_idx" ON "AdsCostEntry" ("workspaceId");--> statement-breakpoint
CREATE INDEX "AdsCostEntry_trackingLinkId_fromDate_idx" ON "AdsCostEntry" ("trackingLinkId","fromDate");--> statement-breakpoint
CREATE INDEX "AdsCostEntry_createdById_idx" ON "AdsCostEntry" ("createdById") WHERE "createdById" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "AdsTrackingLink_workspaceId_name_key" ON "AdsTrackingLink" ("workspaceId","name");--> statement-breakpoint
CREATE INDEX "AdsTrackingLink_inboxId_idx" ON "AdsTrackingLink" ("inboxId");--> statement-breakpoint
CREATE INDEX "AdsTrackingLink_createdById_idx" ON "AdsTrackingLink" ("createdById") WHERE "createdById" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "AdsCostEntry" ADD CONSTRAINT "AdsCostEntry_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsCostEntry" ADD CONSTRAINT "AdsCostEntry_trackingLinkId_AdsTrackingLink_id_fkey" FOREIGN KEY ("trackingLinkId") REFERENCES "AdsTrackingLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsCostEntry" ADD CONSTRAINT "AdsCostEntry_createdById_User_id_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsTrackingLink" ADD CONSTRAINT "AdsTrackingLink_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsTrackingLink" ADD CONSTRAINT "AdsTrackingLink_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsTrackingLink" ADD CONSTRAINT "AdsTrackingLink_createdById_User_id_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ContactReferralEvent" DROP CONSTRAINT "ContactReferralEvent_provider_check", ADD CONSTRAINT "ContactReferralEvent_provider_check" CHECK ("provider" IS NULL OR "provider" IN ('meta', 'google', 'tiktok', 'zalo', 'line', 'telegram')) NOT VALID;--> statement-breakpoint
ALTER TABLE "ContactReferralEvent" DROP CONSTRAINT "ContactReferralEvent_clickIdType_check", ADD CONSTRAINT "ContactReferralEvent_clickIdType_check" CHECK ("clickIdType" IS NULL OR "clickIdType" IN ('ctwa', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'ttclid')) NOT VALID;