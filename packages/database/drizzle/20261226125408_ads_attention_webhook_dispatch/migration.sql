CREATE TYPE "adsAttentionDispatchOutcome" AS ENUM('recorded', 'noSubscribers');--> statement-breakpoint
CREATE TYPE "adsAttentionSummaryReason" AS ENUM('parent', 'limit', 'opening');--> statement-breakpoint
CREATE TABLE "AdsAttentionWebhookSummaryMember" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"webhookId" bigint NOT NULL,
	"summaryId" bigint NOT NULL,
	"eventId" bigint NOT NULL,
	"episodeId" bigint NOT NULL,
	"transition" "adsAttentionTransition" NOT NULL,
	"kind" "adsAttentionKind" NOT NULL,
	"reason" "adsAttentionSummaryReason" NOT NULL,
	"parentEpisodeId" bigint,
	"payload" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "AdsAttentionWebhookSummary" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"webhookId" bigint NOT NULL,
	"network" "advertisingNetwork" NOT NULL,
	"adAccountKey" text NOT NULL,
	"windowStart" timestamp(6) with time zone NOT NULL,
	"windowEnd" timestamp(6) with time zone NOT NULL,
	"individualCount" integer DEFAULT 0 NOT NULL,
	"memberCount" integer DEFAULT 0 NOT NULL,
	"counts" jsonb DEFAULT '{}' NOT NULL,
	"sealedAt" timestamp(6) with time zone,
	"payload" jsonb
);
--> statement-breakpoint
ALTER TABLE "AdsAttentionEvent" ADD COLUMN "suppressedByEpisodeId" bigint;--> statement-breakpoint
ALTER TABLE "AdsAttentionEvent" ADD COLUMN "recipientWebhookIds" bigint[] DEFAULT '{}'::bigint[] NOT NULL;--> statement-breakpoint
ALTER TABLE "AdsAttentionEvent" ADD COLUMN "lastErrorCode" text;--> statement-breakpoint
ALTER TABLE "AdsAttentionEvent" ADD COLUMN "dispatchOutcome" "adsAttentionDispatchOutcome";--> statement-breakpoint
ALTER TABLE "AdsAttentionEvent" DROP COLUMN "claimToken";--> statement-breakpoint
CREATE INDEX "AdsAttentionEvent_workspace_due_idx" ON "AdsAttentionEvent" ("workspaceId","nextAttemptAt","id") WHERE "dispatchedAt" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "AdsAttentionWebhookSummaryMember_episode_key" ON "AdsAttentionWebhookSummaryMember" ("webhookId","episodeId","transition");--> statement-breakpoint
CREATE INDEX "AdsAttentionWebhookSummaryMember_summary_idx" ON "AdsAttentionWebhookSummaryMember" ("summaryId","id");--> statement-breakpoint
CREATE INDEX "AdsAttentionWebhookSummaryMember_workspaceId_idx" ON "AdsAttentionWebhookSummaryMember" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "AdsAttentionWebhookSummary_window_key" ON "AdsAttentionWebhookSummary" ("webhookId","network","adAccountKey","windowStart");--> statement-breakpoint
CREATE INDEX "AdsAttentionWebhookSummary_unsealed_idx" ON "AdsAttentionWebhookSummary" ("windowEnd","id") WHERE "sealedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "AdsAttentionWebhookSummary_sealedAt_idx" ON "AdsAttentionWebhookSummary" ("sealedAt","id") WHERE "sealedAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AdsAttentionWebhookSummary_workspaceId_idx" ON "AdsAttentionWebhookSummary" ("workspaceId");--> statement-breakpoint
ALTER TABLE "AdsAttentionWebhookSummaryMember" ADD CONSTRAINT "AdsAttentionWebhookSummaryMember_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsAttentionWebhookSummaryMember" ADD CONSTRAINT "AdsAttentionWebhookSummaryMember_xRLu0e4WcWUx_fkey" FOREIGN KEY ("summaryId") REFERENCES "AdsAttentionWebhookSummary"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsAttentionWebhookSummary" ADD CONSTRAINT "AdsAttentionWebhookSummary_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsAttentionWebhookSummary" ADD CONSTRAINT "AdsAttentionWebhookSummary_webhookId_Webhook_id_fkey" FOREIGN KEY ("webhookId") REFERENCES "Webhook"("id") ON DELETE CASCADE ON UPDATE CASCADE;