ALTER TABLE "AdsTrackingLink" ADD COLUMN "greeting" text;--> statement-breakpoint
ALTER TABLE "AdsSettings" ADD COLUMN "metaAdAccountIds" text[];--> statement-breakpoint
ALTER TABLE "AdsSettings" ADD COLUMN "tiktokAdvertiserIds" text[];--> statement-breakpoint
CREATE TABLE "AdsAdOwnership" (
	"workspaceId" bigint,
	"network" text,
	"adKey" text,
	"adAccountId" text NOT NULL,
	"campaignId" text,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "AdsAdOwnership_pkey" PRIMARY KEY("workspaceId","network","adKey"),
	CONSTRAINT "AdsAdOwnership_network_check" CHECK ("network" IN ('meta', 'tiktok'))
);
--> statement-breakpoint
CREATE INDEX "AdsAdOwnership_workspaceId_network_adAccountId_idx" ON "AdsAdOwnership" ("workspaceId","network","adAccountId");--> statement-breakpoint
ALTER TABLE "AdsAdOwnership" ADD CONSTRAINT "AdsAdOwnership_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;