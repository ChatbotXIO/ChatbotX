CREATE TYPE "advertisingAccessStatus" AS ENUM('active', 'lost');--> statement-breakpoint
CREATE TYPE "advertisingAccountLifecycle" AS ENUM('active', 'accessLost', 'notSelected', 'deleted');--> statement-breakpoint
CREATE TYPE "advertisingAuthorizationKind" AS ENUM('facebookAdsWorkspace', 'messagingAdsConnection', 'googleAds', 'tiktokAds');--> statement-breakpoint
CREATE TYPE "advertisingEntityStatus" AS ENUM('active', 'paused', 'inReview', 'rejected', 'withIssues', 'archived', 'deleted', 'disabled', 'closed', 'unlisted', 'other');--> statement-breakpoint
CREATE TYPE "advertisingNetwork" AS ENUM('meta', 'google', 'tiktok');--> statement-breakpoint
CREATE TYPE "advertisingSyncJobStatus" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "advertisingSyncKind" AS ENUM('inventory', 'insightsDaily', 'insightsHourly', 'backfill');--> statement-breakpoint
CREATE TYPE "advertisingSyncStatus" AS ENUM('idle', 'queued', 'running');--> statement-breakpoint
CREATE TABLE "AdvertisingAccountAccess" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"advertisingAccountId" bigint NOT NULL,
	"authorizationKind" "advertisingAuthorizationKind" NOT NULL,
	"authorizationId" text NOT NULL,
	"loginCustomerId" text,
	"status" "advertisingAccessStatus" DEFAULT 'active'::"advertisingAccessStatus" NOT NULL,
	"lastVerifiedAt" timestamp(6) with time zone,
	"lastSeenGeneration" integer DEFAULT 0 NOT NULL,
	"lastErrorCategory" text
);
--> statement-breakpoint
CREATE TABLE "AdvertisingAccount" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" "advertisingNetwork" NOT NULL,
	"accountKey" text NOT NULL,
	"name" text,
	"currency" text,
	"timezone" text,
	"lifecycle" "advertisingAccountLifecycle" DEFAULT 'active'::"advertisingAccountLifecycle" NOT NULL,
	"status" "advertisingEntityStatus" DEFAULT 'other'::"advertisingEntityStatus" NOT NULL,
	"providerStatus" text,
	"capabilities" jsonb DEFAULT '{}' NOT NULL,
	"lastReportRequestedAt" timestamp(6) with time zone,
	"firstSeenAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp(6) with time zone,
	"lastSeenGeneration" integer DEFAULT 0 NOT NULL,
	"tombstonedAt" timestamp(6) with time zone,
	"credentialId" text
);
--> statement-breakpoint
CREATE TABLE "AdvertisingAd" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" "advertisingNetwork" NOT NULL,
	"adKey" text NOT NULL,
	"advertisingAccountId" bigint NOT NULL,
	"advertisingCampaignId" bigint NOT NULL,
	"advertisingAdSetId" bigint NOT NULL,
	"campaignKey" text NOT NULL,
	"adSetKey" text NOT NULL,
	"creativeKey" text,
	"aliasKeys" text[] DEFAULT '{}'::text[] NOT NULL,
	"name" text,
	"configuredStatus" text,
	"effectiveStatus" text,
	"status" "advertisingEntityStatus" DEFAULT 'other'::"advertisingEntityStatus" NOT NULL,
	"providerStatus" text,
	"statusReasons" jsonb DEFAULT '[]' NOT NULL,
	"reviewStatus" text,
	"providerCreatedAt" timestamp(6) with time zone,
	"providerUpdatedAt" timestamp(6) with time zone,
	"firstSeenAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp(6) with time zone,
	"lastSeenGeneration" integer DEFAULT 0 NOT NULL,
	"firstMissedAt" timestamp(6) with time zone,
	"tombstonedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "AdvertisingAdSet" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"advertisingAccountId" bigint NOT NULL,
	"advertisingCampaignId" bigint NOT NULL,
	"adSetKey" text NOT NULL,
	"campaignKey" text NOT NULL,
	"bidStrategy" text,
	"billingEvent" text,
	"optimizationGoal" text,
	"name" text,
	"configuredStatus" text,
	"effectiveStatus" text,
	"status" "advertisingEntityStatus" DEFAULT 'other'::"advertisingEntityStatus" NOT NULL,
	"providerStatus" text,
	"statusReasons" jsonb DEFAULT '[]' NOT NULL,
	"reviewStatus" text,
	"providerCreatedAt" timestamp(6) with time zone,
	"providerUpdatedAt" timestamp(6) with time zone,
	"firstSeenAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp(6) with time zone,
	"lastSeenGeneration" integer DEFAULT 0 NOT NULL,
	"firstMissedAt" timestamp(6) with time zone,
	"tombstonedAt" timestamp(6) with time zone,
	"dailyBudget" numeric(38,9),
	"lifetimeBudget" numeric(38,9),
	"spendCap" numeric(38,9),
	"budgetCurrency" text,
	"startAt" timestamp(6) with time zone,
	"endAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "AdvertisingAuthorizationDiscovery" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" "advertisingNetwork" NOT NULL,
	"authorizationKind" "advertisingAuthorizationKind" NOT NULL,
	"authorizationId" text NOT NULL,
	"status" "advertisingSyncStatus" DEFAULT 'idle'::"advertisingSyncStatus" NOT NULL,
	"claimToken" text,
	"lastHeartbeatAt" timestamp(6) with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"nextDiscoveryAt" timestamp(6) with time zone,
	"lastAttemptAt" timestamp(6) with time zone,
	"lastTraversalGeneration" integer DEFAULT 0 NOT NULL,
	"lastCompletedAt" timestamp(6) with time zone,
	"lastErrorCategory" text,
	"waitReason" text,
	"lastRequestedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "AdvertisingCampaign" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"advertisingAccountId" bigint NOT NULL,
	"campaignKey" text NOT NULL,
	"objective" text,
	"buyingType" text,
	"name" text,
	"configuredStatus" text,
	"effectiveStatus" text,
	"status" "advertisingEntityStatus" DEFAULT 'other'::"advertisingEntityStatus" NOT NULL,
	"providerStatus" text,
	"statusReasons" jsonb DEFAULT '[]' NOT NULL,
	"reviewStatus" text,
	"providerCreatedAt" timestamp(6) with time zone,
	"providerUpdatedAt" timestamp(6) with time zone,
	"firstSeenAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp(6) with time zone,
	"lastSeenGeneration" integer DEFAULT 0 NOT NULL,
	"firstMissedAt" timestamp(6) with time zone,
	"tombstonedAt" timestamp(6) with time zone,
	"dailyBudget" numeric(38,9),
	"lifetimeBudget" numeric(38,9),
	"spendCap" numeric(38,9),
	"budgetCurrency" text,
	"startAt" timestamp(6) with time zone,
	"endAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "AdvertisingSyncJob" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"advertisingAccountId" bigint NOT NULL,
	"kind" "advertisingSyncKind" NOT NULL,
	"status" "advertisingSyncJobStatus" DEFAULT 'queued'::"advertisingSyncJobStatus" NOT NULL,
	"requestedBy" text,
	"queueToken" text,
	"startedAt" timestamp(6) with time zone,
	"finishedAt" timestamp(6) with time zone,
	"errorCategory" text,
	"objectCount" integer
);
--> statement-breakpoint
CREATE TABLE "AdvertisingSyncState" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"advertisingAccountId" bigint NOT NULL,
	"kind" "advertisingSyncKind" NOT NULL,
	"status" "advertisingSyncStatus" DEFAULT 'idle'::"advertisingSyncStatus" NOT NULL,
	"queueToken" text,
	"queueExpiresAt" timestamp(6) with time zone,
	"claimToken" text,
	"lastHeartbeatAt" timestamp(6) with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"cadenceMinutes" integer,
	"nextSyncAt" timestamp(6) with time zone,
	"lastRequestedAt" timestamp(6) with time zone,
	"lastAttemptAt" timestamp(6) with time zone,
	"lastSuccessAt" timestamp(6) with time zone,
	"lastErrorCategory" text,
	"waitReason" text,
	"currentGeneration" integer DEFAULT 0 NOT NULL,
	"lastObjectCount" integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingAccountAccess_path_key" ON "AdvertisingAccountAccess" ("advertisingAccountId","authorizationKind","authorizationId");--> statement-breakpoint
CREATE INDEX "AdvertisingAccountAccess_workspaceId_account_idx" ON "AdvertisingAccountAccess" ("workspaceId","advertisingAccountId");--> statement-breakpoint
CREATE INDEX "AdvertisingAccount_credential_idx" ON "AdvertisingAccount" ("network","credentialId","workspaceId") WHERE "lifecycle" = 'active' AND "tombstonedAt" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingAccount_account_key" ON "AdvertisingAccount" ("workspaceId","network","accountKey");--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingAccount_workspaceId_id_key" ON "AdvertisingAccount" ("workspaceId","id");--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingAd_ad_key" ON "AdvertisingAd" ("workspaceId","network","adKey");--> statement-breakpoint
CREATE INDEX "AdvertisingAd_workspaceId_account_idx" ON "AdvertisingAd" ("workspaceId","advertisingAccountId");--> statement-breakpoint
CREATE INDEX "AdvertisingAd_campaign_idx" ON "AdvertisingAd" ("advertisingAccountId","advertisingCampaignId");--> statement-breakpoint
CREATE INDEX "AdvertisingAd_adSet_idx" ON "AdvertisingAd" ("advertisingAccountId","advertisingAdSetId");--> statement-breakpoint
CREATE INDEX "AdvertisingAd_tombstoned_idx" ON "AdvertisingAd" ("tombstonedAt","id") WHERE "tombstonedAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AdvertisingAd_problem_idx" ON "AdvertisingAd" ("advertisingAccountId","adKey") WHERE "status" IN ('rejected', 'withIssues') AND "tombstonedAt" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingAdSet_adSet_key" ON "AdvertisingAdSet" ("advertisingAccountId","adSetKey");--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingAdSet_account_id_key" ON "AdvertisingAdSet" ("advertisingAccountId","id");--> statement-breakpoint
CREATE INDEX "AdvertisingAdSet_workspaceId_account_idx" ON "AdvertisingAdSet" ("workspaceId","advertisingAccountId");--> statement-breakpoint
CREATE INDEX "AdvertisingAdSet_campaign_idx" ON "AdvertisingAdSet" ("advertisingAccountId","advertisingCampaignId");--> statement-breakpoint
CREATE INDEX "AdvertisingAdSet_tombstoned_idx" ON "AdvertisingAdSet" ("tombstonedAt","id") WHERE "tombstonedAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AdvertisingAdSet_problem_idx" ON "AdvertisingAdSet" ("advertisingAccountId","adSetKey") WHERE "status" IN ('rejected', 'withIssues') AND "tombstonedAt" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingAuthorizationDiscovery_authorization_key" ON "AdvertisingAuthorizationDiscovery" ("workspaceId","authorizationKind","authorizationId");--> statement-breakpoint
CREATE INDEX "AdvertisingAuthorizationDiscovery_due_idx" ON "AdvertisingAuthorizationDiscovery" ("nextDiscoveryAt","id") WHERE "status" = 'idle';--> statement-breakpoint
CREATE INDEX "AdvertisingAuthorizationDiscovery_queued_idx" ON "AdvertisingAuthorizationDiscovery" ("updatedAt","id") WHERE "status" = 'queued';--> statement-breakpoint
CREATE INDEX "AdvertisingAuthorizationDiscovery_stalled_idx" ON "AdvertisingAuthorizationDiscovery" ("lastHeartbeatAt","id") WHERE "status" = 'running';--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingCampaign_campaign_key" ON "AdvertisingCampaign" ("advertisingAccountId","campaignKey");--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingCampaign_account_id_key" ON "AdvertisingCampaign" ("advertisingAccountId","id");--> statement-breakpoint
CREATE INDEX "AdvertisingCampaign_workspaceId_account_idx" ON "AdvertisingCampaign" ("workspaceId","advertisingAccountId");--> statement-breakpoint
CREATE INDEX "AdvertisingCampaign_tombstoned_idx" ON "AdvertisingCampaign" ("tombstonedAt","id") WHERE "tombstonedAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AdvertisingCampaign_problem_idx" ON "AdvertisingCampaign" ("advertisingAccountId","campaignKey") WHERE "status" IN ('rejected', 'withIssues') AND "tombstonedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "AdvertisingSyncJob_workspaceId_account_idx" ON "AdvertisingSyncJob" ("workspaceId","advertisingAccountId","createdAt");--> statement-breakpoint
CREATE INDEX "AdvertisingSyncJob_createdAt_idx" ON "AdvertisingSyncJob" ("createdAt","id");--> statement-breakpoint
CREATE INDEX "AdvertisingSyncJob_open_idx" ON "AdvertisingSyncJob" ("workspaceId","advertisingAccountId") WHERE "status" IN ('queued', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingSyncState_account_kind_key" ON "AdvertisingSyncState" ("advertisingAccountId","kind");--> statement-breakpoint
CREATE INDEX "AdvertisingSyncState_workspaceId_account_idx" ON "AdvertisingSyncState" ("workspaceId","advertisingAccountId");--> statement-breakpoint
CREATE INDEX "AdvertisingSyncState_due_idx" ON "AdvertisingSyncState" ("nextSyncAt","id") WHERE "status" = 'idle';--> statement-breakpoint
CREATE INDEX "AdvertisingSyncState_queued_idx" ON "AdvertisingSyncState" ("queueExpiresAt","id") WHERE "status" = 'queued';--> statement-breakpoint
CREATE INDEX "AdvertisingSyncState_stalled_idx" ON "AdvertisingSyncState" ("lastHeartbeatAt","id") WHERE "status" = 'running';--> statement-breakpoint
ALTER TABLE "AdvertisingAccountAccess" ADD CONSTRAINT "AdvertisingAccountAccess_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAccountAccess" ADD CONSTRAINT "AdvertisingAccountAccess_account_fkey" FOREIGN KEY ("workspaceId","advertisingAccountId") REFERENCES "AdvertisingAccount"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAccount" ADD CONSTRAINT "AdvertisingAccount_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAd" ADD CONSTRAINT "AdvertisingAd_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAd" ADD CONSTRAINT "AdvertisingAd_account_fkey" FOREIGN KEY ("workspaceId","advertisingAccountId") REFERENCES "AdvertisingAccount"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAd" ADD CONSTRAINT "AdvertisingAd_campaign_fkey" FOREIGN KEY ("advertisingAccountId","advertisingCampaignId") REFERENCES "AdvertisingCampaign"("advertisingAccountId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAd" ADD CONSTRAINT "AdvertisingAd_adSet_fkey" FOREIGN KEY ("advertisingAccountId","advertisingAdSetId") REFERENCES "AdvertisingAdSet"("advertisingAccountId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAdSet" ADD CONSTRAINT "AdvertisingAdSet_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAdSet" ADD CONSTRAINT "AdvertisingAdSet_account_fkey" FOREIGN KEY ("workspaceId","advertisingAccountId") REFERENCES "AdvertisingAccount"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAdSet" ADD CONSTRAINT "AdvertisingAdSet_campaign_fkey" FOREIGN KEY ("advertisingAccountId","advertisingCampaignId") REFERENCES "AdvertisingCampaign"("advertisingAccountId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingAuthorizationDiscovery" ADD CONSTRAINT "AdvertisingAuthorizationDiscovery_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingCampaign" ADD CONSTRAINT "AdvertisingCampaign_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingCampaign" ADD CONSTRAINT "AdvertisingCampaign_account_fkey" FOREIGN KEY ("workspaceId","advertisingAccountId") REFERENCES "AdvertisingAccount"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingSyncJob" ADD CONSTRAINT "AdvertisingSyncJob_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingSyncJob" ADD CONSTRAINT "AdvertisingSyncJob_account_fkey" FOREIGN KEY ("workspaceId","advertisingAccountId") REFERENCES "AdvertisingAccount"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingSyncState" ADD CONSTRAINT "AdvertisingSyncState_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingSyncState" ADD CONSTRAINT "AdvertisingSyncState_account_fkey" FOREIGN KEY ("workspaceId","advertisingAccountId") REFERENCES "AdvertisingAccount"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;