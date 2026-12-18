CREATE TYPE "messagingAdKind" AS ENUM('messaging', 'partnership');--> statement-breakpoint
CREATE TABLE "IntegrationTiktokAds" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"integrationId" bigint NOT NULL,
	"auth" jsonb NOT NULL,
	"scopes" jsonb DEFAULT '[]' NOT NULL,
	"advertisers" jsonb DEFAULT '[]' NOT NULL
);--> statement-breakpoint
CREATE TABLE "PendingAdClick" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"contactInboxId" bigint NOT NULL,
	"sourceId" text NOT NULL,
	"referral" jsonb NOT NULL
);--> statement-breakpoint
ALTER TABLE "MessagingAdOperation" ADD COLUMN "kind" "messagingAdKind" DEFAULT 'messaging'::"messagingAdKind" NOT NULL;--> statement-breakpoint
ALTER TABLE "MessagingAdOperation" ADD COLUMN "partnershipInput" jsonb;--> statement-breakpoint
ALTER TABLE "MessagingAdOperation" ADD COLUMN "idempotencyKey" text;--> statement-breakpoint
ALTER TABLE "MessagingAdOperation" ALTER COLUMN "input" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationTiktokAds_integrationId_key" ON "IntegrationTiktokAds" ("integrationId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationTiktokAds_workspaceId_key" ON "IntegrationTiktokAds" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "PendingAdClick_contactInboxId_sourceId_key" ON "PendingAdClick" ("contactInboxId","sourceId");--> statement-breakpoint
CREATE INDEX "PendingAdClick_workspaceId_idx" ON "PendingAdClick" ("workspaceId");--> statement-breakpoint
CREATE INDEX "PendingAdClick_createdAt_id_idx" ON "PendingAdClick" ("createdAt","id");--> statement-breakpoint
ALTER TABLE "MessagingAdOperation" ADD CONSTRAINT "MessagingAdOperation_kind_input_check" CHECK (("kind" = 'messaging' AND "input" IS NOT NULL AND "partnershipInput" IS NULL) OR ("kind" = 'partnership' AND "partnershipInput" IS NOT NULL AND "input" IS NULL AND "channel" = 'instagram')) NOT VALID;--> statement-breakpoint
ALTER TABLE "ConnectSession" DROP CONSTRAINT "ConnectSession_purpose_check", ADD CONSTRAINT "ConnectSession_purpose_check" CHECK ("purpose" IN ('connect', 'reconnect', 'capi', 'whatsapp_reconnect', 'facebook_ads', 'tiktok_ads', 'messaging_ads', 'lead_ads', 'meta_catalog')) NOT VALID;--> statement-breakpoint
ALTER TABLE "IntegrationTiktokAds" ADD CONSTRAINT "IntegrationTiktokAds_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationTiktokAds" ADD CONSTRAINT "IntegrationTiktokAds_integrationId_Integration_id_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "PendingAdClick" ADD CONSTRAINT "PendingAdClick_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "PendingAdClick" ADD CONSTRAINT "PendingAdClick_contactInboxId_ContactInbox_id_fkey" FOREIGN KEY ("contactInboxId") REFERENCES "ContactInbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
