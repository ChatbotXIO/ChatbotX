ALTER TYPE "googleAdsEventSource" ADD VALUE 'lead';--> statement-breakpoint
CREATE TABLE "AdsLeadSignalDestination" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" text NOT NULL,
	"adAccountId" text NOT NULL,
	"stages" jsonb NOT NULL,
	"updatedByUserId" bigint
);
--> statement-breakpoint
CREATE TABLE "AdsLeadSignal" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"leadId" bigint NOT NULL,
	"network" text NOT NULL,
	"adAccountId" text NOT NULL,
	"stage" text NOT NULL,
	"state" text NOT NULL,
	"reason" text,
	"statusVersion" integer NOT NULL,
	"nextAttemptAt" timestamp(6) with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"eventTime" timestamp(6) with time zone NOT NULL,
	"value" numeric(20,6),
	"currency" text,
	"destination" jsonb,
	"clickId" text,
	"deliveryRef" bigint,
	"sentAt" timestamp(6) with time zone
);
--> statement-breakpoint
ALTER TABLE "FacebookLeadAdsLead" ADD COLUMN "clickId" text;--> statement-breakpoint
CREATE UNIQUE INDEX "AdsLeadSignalDestination_workspaceId_network_account_key" ON "AdsLeadSignalDestination" ("workspaceId","network","adAccountId");--> statement-breakpoint
CREATE UNIQUE INDEX "AdsLeadSignal_leadId_stage_key" ON "AdsLeadSignal" ("leadId","stage") WHERE "state" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "AdsLeadSignal_workspaceId_leadId_idx" ON "AdsLeadSignal" ("workspaceId","leadId");--> statement-breakpoint
CREATE INDEX "AdsLeadSignal_leadId_idx" ON "AdsLeadSignal" ("leadId");--> statement-breakpoint
CREATE INDEX "AdsLeadSignal_due_idx" ON "AdsLeadSignal" ("state","nextAttemptAt") WHERE "state" IN ('pending', 'claimed', 'handedOff');--> statement-breakpoint
ALTER TABLE "AdsLeadSignalDestination" ADD CONSTRAINT "AdsLeadSignalDestination_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsLeadSignal" ADD CONSTRAINT "AdsLeadSignal_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsLeadSignal" ADD CONSTRAINT "AdsLeadSignal_leadId_FacebookLeadAdsLead_id_fkey" FOREIGN KEY ("leadId") REFERENCES "FacebookLeadAdsLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;