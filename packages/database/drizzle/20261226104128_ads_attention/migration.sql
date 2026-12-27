-- Runs in one transaction. The only statements on a PR 1 table are the three ADD COLUMN on
-- "AdvertisingSyncState" (nullable, no default: a catalog change, no table rewrite or scan). No backfill:
-- the writers fill the new columns and rows (docs/ads-operations.md, "Upgrade from PR 1").
CREATE TYPE "adsAttentionKind" AS ENUM('accountUnavailable', 'billingWarning', 'paymentBlocker', 'rejected', 'deliveryIssue', 'reconnect', 'syncFailing');--> statement-breakpoint
CREATE TYPE "adsAttentionSource" AS ENUM('discovery', 'inventory', 'healthScanner', 'liveCheck', 'deletion');--> statement-breakpoint
CREATE TYPE "adsAttentionState" AS ENUM('open', 'resolved');--> statement-breakpoint
CREATE TYPE "adsAttentionTransition" AS ENUM('opened', 'resolved');--> statement-breakpoint
CREATE TYPE "adsAttentionVerdict" AS ENUM('failing', 'healthy', 'unknown');--> statement-breakpoint
CREATE TABLE "AdsAttentionAccount" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" "advertisingNetwork" NOT NULL,
	"adAccountKey" text NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"lastReadRevision" bigint DEFAULT 0 NOT NULL,
	"discoveryBillingVerdict" "adsAttentionVerdict" DEFAULT 'unknown'::"adsAttentionVerdict" NOT NULL,
	"discoveryBillingReasonCode" text,
	"inventoryBillingVerdict" "adsAttentionVerdict" DEFAULT 'unknown'::"adsAttentionVerdict" NOT NULL,
	"inventoryBillingReasonCode" text,
	"healthCheckDueAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "AdsAttentionChange" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" "advertisingNetwork" NOT NULL,
	"adAccountKey" text NOT NULL,
	"subjectKey" text NOT NULL,
	"kind" "adsAttentionKind" NOT NULL,
	"verdict" "adsAttentionVerdict" NOT NULL,
	"reasonCode" text,
	"revision" bigint NOT NULL,
	"observedAt" timestamp(6) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "AdsAttentionEvent" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"attentionItemId" bigint NOT NULL,
	"episodeId" bigint NOT NULL,
	"transition" "adsAttentionTransition" NOT NULL,
	"network" "advertisingNetwork" NOT NULL,
	"adAccountKey" text NOT NULL,
	"subjectKey" text NOT NULL,
	"kind" "adsAttentionKind" NOT NULL,
	"itemRevision" bigint NOT NULL,
	"occurredAt" timestamp(6) with time zone NOT NULL,
	"reasonCode" text,
	"source" "adsAttentionSource" NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"nextAttemptAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"claimToken" text,
	"dispatchedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "AdsAttentionItem" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" "advertisingNetwork" NOT NULL,
	"adAccountKey" text NOT NULL,
	"subjectKey" text NOT NULL,
	"kind" "adsAttentionKind" NOT NULL,
	"state" "adsAttentionState" DEFAULT 'open'::"adsAttentionState" NOT NULL,
	"episodeId" bigint NOT NULL,
	"revision" bigint NOT NULL,
	"reasonCode" text,
	"openedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"lastObservedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"resolvedAt" timestamp(6) with time zone,
	CONSTRAINT "AdsAttentionItem_state_resolvedAt_check" CHECK (("state" = 'open') = ("resolvedAt" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "AdvertisingSyncState" ADD COLUMN "queuedSince" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "AdvertisingSyncState" ADD COLUMN "failingSince" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "AdvertisingSyncState" ADD COLUMN "failureReasonCode" text;--> statement-breakpoint
CREATE UNIQUE INDEX "AdsAttentionAccount_account_key" ON "AdsAttentionAccount" ("workspaceId","network","adAccountKey");--> statement-breakpoint
CREATE INDEX "AdsAttentionAccount_healthCheckDueAt_idx" ON "AdsAttentionAccount" ("healthCheckDueAt","id") WHERE "healthCheckDueAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AdsAttentionChange_account_revision_idx" ON "AdsAttentionChange" ("workspaceId","network","adAccountKey","revision");--> statement-breakpoint
CREATE INDEX "AdsAttentionChange_subject_idx" ON "AdsAttentionChange" ("workspaceId","network","adAccountKey","subjectKey");--> statement-breakpoint
CREATE UNIQUE INDEX "AdsAttentionEvent_episode_transition_key" ON "AdsAttentionEvent" ("episodeId","transition");--> statement-breakpoint
CREATE INDEX "AdsAttentionEvent_due_idx" ON "AdsAttentionEvent" ("nextAttemptAt","id") WHERE "dispatchedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "AdsAttentionEvent_dispatchedAt_idx" ON "AdsAttentionEvent" ("dispatchedAt","id") WHERE "dispatchedAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AdsAttentionEvent_workspaceId_idx" ON "AdsAttentionEvent" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "AdsAttentionItem_subject_kind_key" ON "AdsAttentionItem" ("workspaceId","network","adAccountKey","subjectKey","kind");--> statement-breakpoint
CREATE INDEX "AdsAttentionItem_workspaceId_open_idx" ON "AdsAttentionItem" ("workspaceId","openedAt" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "state" = 'open';--> statement-breakpoint
CREATE INDEX "AdsAttentionItem_resolvedAt_idx" ON "AdsAttentionItem" ("resolvedAt","id") WHERE "state" = 'resolved';--> statement-breakpoint
ALTER TABLE "AdsAttentionAccount" ADD CONSTRAINT "AdsAttentionAccount_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsAttentionChange" ADD CONSTRAINT "AdsAttentionChange_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsAttentionEvent" ADD CONSTRAINT "AdsAttentionEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsAttentionItem" ADD CONSTRAINT "AdsAttentionItem_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;