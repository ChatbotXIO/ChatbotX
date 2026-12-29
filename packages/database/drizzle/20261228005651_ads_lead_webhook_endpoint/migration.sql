CREATE TABLE "AdsLeadWebhookEndpoint" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" text NOT NULL,
	"adAccountId" text NOT NULL,
	"publicId" text NOT NULL,
	"keyHash" text NOT NULL,
	"keyHint" text NOT NULL,
	"previousKeys" jsonb DEFAULT '[]' NOT NULL,
	"lastReceivedAt" timestamp(6) with time zone,
	"lastTestReceivedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "AdsLeadWebhookEndpoint_publicId_key" ON "AdsLeadWebhookEndpoint" ("publicId");--> statement-breakpoint
CREATE UNIQUE INDEX "AdsLeadWebhookEndpoint_workspaceId_network_account_key" ON "AdsLeadWebhookEndpoint" ("workspaceId","network","adAccountId");--> statement-breakpoint
ALTER TABLE "AdsLeadWebhookEndpoint" ADD CONSTRAINT "AdsLeadWebhookEndpoint_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;