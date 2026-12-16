SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "aiMediaJobKind" AS ENUM('image', 'video', 'carousel', 'aiVideo');--> statement-breakpoint
CREATE TYPE "aiMediaJobStatus" AS ENUM('queued', 'running', 'ready', 'failed', 'canceled');--> statement-breakpoint
CREATE TYPE "MediaLibraryFileStatus" AS ENUM('processing', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "publishDestinationProfileFactsStatus" AS ENUM('ok', 'noPermission', 'unsupported');--> statement-breakpoint
CREATE TYPE "publishDestinationProfileStatus" AS ENUM('building', 'ready', 'thin', 'failed');--> statement-breakpoint
CREATE TYPE "socialPostApprovalState" AS ENUM('pending', 'approved', 'rejected', 'expired');--> statement-breakpoint
CREATE TYPE "socialPostPlanFormat" AS ENUM('image', 'carousel', 'video');--> statement-breakpoint
CREATE TYPE "socialPostPlanItemStatus" AS ENUM('planned', 'skipped', 'drafting', 'drafted', 'failed');--> statement-breakpoint
CREATE TYPE "socialPostPlanStatus" AS ENUM('ready', 'drafting', 'done');--> statement-breakpoint
CREATE TYPE "socialPostRecurrenceMode" AS ENUM('copy', 'ai');--> statement-breakpoint
ALTER TYPE "socialPostCreatedVia" ADD VALUE 'aiSeries';--> statement-breakpoint
ALTER TYPE "socialPostRecurrenceOutcome" ADD VALUE 'prepared';--> statement-breakpoint
ALTER TYPE "socialPostRecurrenceOutcome" ADD VALUE 'approved';--> statement-breakpoint
ALTER TYPE "socialPostRecurrenceOutcome" ADD VALUE 'expired';--> statement-breakpoint
ALTER TYPE "socialPostRecurrenceOutcome" ADD VALUE 'rejected';--> statement-breakpoint
ALTER TYPE "socialPostRecurrenceOutcome" ADD VALUE 'prepareFailed';--> statement-breakpoint
CREATE TABLE "AiMediaJob" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"createdBy" bigint,
	"origin" text NOT NULL,
	"kind" "aiMediaJobKind" NOT NULL,
	"status" "aiMediaJobStatus" NOT NULL,
	"progress" jsonb NOT NULL,
	"input" jsonb NOT NULL,
	"resultFileIds" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"providerTaskId" text,
	"attempt" integer DEFAULT 0 NOT NULL,
	"leaseExpiresAt" timestamp(6) with time zone,
	"queuedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"errorCode" text,
	"idempotencyKey" text
);
--> statement-breakpoint
CREATE TABLE "IntegrationElevenLabs" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"auth" jsonb NOT NULL,
	"workspaceId" bigint NOT NULL,
	"integrationId" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "IntegrationSeedance" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"auth" jsonb NOT NULL,
	"workspaceId" bigint NOT NULL,
	"integrationId" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "PublishDestinationProfile" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"publishDestinationId" bigint NOT NULL,
	"data" jsonb NOT NULL,
	"instructions" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"status" "publishDestinationProfileStatus" NOT NULL,
	"builtAt" timestamp(6) with time zone,
	"factsStatus" "publishDestinationProfileFactsStatus" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "SocialPostAiSettings" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"choices" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "SocialPostPlanItem" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"planId" bigint NOT NULL,
	"workspaceId" bigint NOT NULL,
	"position" integer NOT NULL,
	"date" text NOT NULL,
	"time" text NOT NULL,
	"format" "socialPostPlanFormat" NOT NULL,
	"idea" jsonb NOT NULL,
	"status" "socialPostPlanItemStatus" DEFAULT 'planned'::"socialPostPlanItemStatus" NOT NULL,
	"socialPostId" bigint,
	"errorCode" text,
	"attempt" integer DEFAULT 0 NOT NULL,
	"leaseExpiresAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "SocialPostPlan" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"createdBy" bigint,
	"destinationIds" text[] NOT NULL,
	"days" integer NOT NULL,
	"postsPerWeek" integer NOT NULL,
	"timezone" text NOT NULL,
	"language" text,
	"status" "socialPostPlanStatus" DEFAULT 'ready'::"socialPostPlanStatus" NOT NULL,
	"draftingLeaseExpiresAt" timestamp(6) with time zone,
	CONSTRAINT "SocialPostPlan_days_check" CHECK ("days" IN (7, 30)),
	CONSTRAINT "SocialPostPlan_postsPerWeek_check" CHECK ("postsPerWeek" BETWEEN 1 AND 7)
);
--> statement-breakpoint
CREATE TABLE "WorkspaceOccasion" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"name" text NOT NULL,
	"month" integer NOT NULL,
	"day" integer NOT NULL,
	"year" integer,
	"repeatsYearly" boolean NOT NULL,
	CONSTRAINT "WorkspaceOccasion_month_check" CHECK ("month" BETWEEN 1 AND 12),
	CONSTRAINT "WorkspaceOccasion_day_check" CHECK ("day" BETWEEN 1 AND 31),
	CONSTRAINT "WorkspaceOccasion_year_check" CHECK ("repeatsYearly" OR "year" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "MediaLibraryFile" ADD COLUMN "aiGenerated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "MediaLibraryFile" ADD COLUMN "status" "MediaLibraryFileStatus" DEFAULT 'ready'::"MediaLibraryFileStatus" NOT NULL;--> statement-breakpoint
ALTER TABLE "MediaLibraryFile" ADD COLUMN "statusReason" text;--> statement-breakpoint
ALTER TABLE "MediaLibraryFile" ADD COLUMN "originalPath" text;--> statement-breakpoint
ALTER TABLE "MediaLibraryFile" ADD COLUMN "width" integer;--> statement-breakpoint
ALTER TABLE "MediaLibraryFile" ADD COLUMN "height" integer;--> statement-breakpoint
ALTER TABLE "MediaLibraryFile" ADD COLUMN "durationMs" integer;--> statement-breakpoint
ALTER TABLE "SocialPost" ADD COLUMN "approvalState" "socialPostApprovalState";--> statement-breakpoint
ALTER TABLE "SocialPost" ADD COLUMN "approvalSlotAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "SocialPost" ADD COLUMN "aiStudio" jsonb;--> statement-breakpoint
ALTER TABLE "SocialPostFeed" ADD COLUMN "aiTextMode" text DEFAULT 'shared' NOT NULL;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrence" ADD COLUMN "mode" "socialPostRecurrenceMode" DEFAULT 'copy'::"socialPostRecurrenceMode" NOT NULL;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrence" ADD COLUMN "aiTopic" text;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrence" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrence" ADD COLUMN "aiSchedule" jsonb;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrence" ADD COLUMN "aiMemory" jsonb;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrence" ADD COLUMN "aiPrepareLeaseExpiresAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrence" ADD COLUMN "aiPrepareAttempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrence" ADD COLUMN "aiPrepareFence" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrenceOccurrence" ADD COLUMN "errorCode" text;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrenceOccurrence" ADD COLUMN "writtenFacts" jsonb;--> statement-breakpoint
ALTER TABLE "SocialPostSnippet" ADD COLUMN "isDefault" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "AiMediaJob_workspaceId_status_idx" ON "AiMediaJob" ("workspaceId","status");--> statement-breakpoint
CREATE INDEX "AiMediaJob_workspaceId_kind_createdAt_idx" ON "AiMediaJob" ("workspaceId","kind","createdAt");--> statement-breakpoint
CREATE INDEX "AiMediaJob_live_leaseExpiresAt_id_idx" ON "AiMediaJob" ("leaseExpiresAt","id") WHERE "status" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX "AiMediaJob_workspaceId_idempotencyKey_idx" ON "AiMediaJob" ("workspaceId","idempotencyKey") WHERE "idempotencyKey" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "AiMediaJob_createdBy_idx" ON "AiMediaJob" ("createdBy") WHERE "createdBy" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationElevenLabs_workspaceId_key" ON "IntegrationElevenLabs" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationElevenLabs_integrationId_key" ON "IntegrationElevenLabs" ("integrationId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationSeedance_workspaceId_key" ON "IntegrationSeedance" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationSeedance_integrationId_key" ON "IntegrationSeedance" ("integrationId");--> statement-breakpoint
CREATE UNIQUE INDEX "PublishDestinationProfile_destination_key" ON "PublishDestinationProfile" ("publishDestinationId");--> statement-breakpoint
CREATE INDEX "PublishDestinationProfile_workspaceId_idx" ON "PublishDestinationProfile" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "SocialPostAiSettings_workspaceId_key" ON "SocialPostAiSettings" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "SocialPostPlanItem_planId_position_key" ON "SocialPostPlanItem" ("planId","position");--> statement-breakpoint
CREATE INDEX "SocialPostPlanItem_workspaceId_idx" ON "SocialPostPlanItem" ("workspaceId");--> statement-breakpoint
CREATE INDEX "SocialPostPlanItem_socialPostId_idx" ON "SocialPostPlanItem" ("socialPostId") WHERE "socialPostId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "SocialPostPlan_workspaceId_createdAt_idx" ON "SocialPostPlan" ("workspaceId","createdAt" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "SocialPostPlan_createdBy_idx" ON "SocialPostPlan" ("createdBy") WHERE "createdBy" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "SocialPostPlan_workspaceId_drafting_key" ON "SocialPostPlan" ("workspaceId") WHERE "status" = 'drafting';--> statement-breakpoint
CREATE INDEX "SocialPostRecurrence_aiDue_idx" ON "SocialPostRecurrence" ("nextRunAt","id") WHERE "mode" = 'ai' AND "endedAt" IS NULL AND "pausedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "SocialPostRecurrence_aiWorkspace_idx" ON "SocialPostRecurrence" ("workspaceId") WHERE "mode" = 'ai' AND "endedAt" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "SocialPostSnippet_workspaceId_default_key" ON "SocialPostSnippet" ("workspaceId") WHERE "isDefault";--> statement-breakpoint
CREATE INDEX "WorkspaceOccasion_workspaceId_idx" ON "WorkspaceOccasion" ("workspaceId","month","day");--> statement-breakpoint
ALTER TABLE "AiMediaJob" ADD CONSTRAINT "AiMediaJob_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AiMediaJob" ADD CONSTRAINT "AiMediaJob_createdBy_User_id_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationElevenLabs" ADD CONSTRAINT "IntegrationElevenLabs_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationElevenLabs" ADD CONSTRAINT "IntegrationElevenLabs_integrationId_Integration_id_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationSeedance" ADD CONSTRAINT "IntegrationSeedance_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationSeedance" ADD CONSTRAINT "IntegrationSeedance_integrationId_Integration_id_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "PublishDestinationProfile" ADD CONSTRAINT "PublishDestinationProfile_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "PublishDestinationProfile" ADD CONSTRAINT "PublishDestinationProfile_rH2Ko7He1qeZ_fkey" FOREIGN KEY ("publishDestinationId") REFERENCES "PublishDestination"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "SocialPostAiSettings" ADD CONSTRAINT "SocialPostAiSettings_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "SocialPostPlanItem" ADD CONSTRAINT "SocialPostPlanItem_planId_SocialPostPlan_id_fkey" FOREIGN KEY ("planId") REFERENCES "SocialPostPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "SocialPostPlanItem" ADD CONSTRAINT "SocialPostPlanItem_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "SocialPostPlanItem" ADD CONSTRAINT "SocialPostPlanItem_socialPostId_SocialPost_id_fkey" FOREIGN KEY ("socialPostId") REFERENCES "SocialPost"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "SocialPostPlan" ADD CONSTRAINT "SocialPostPlan_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "SocialPostPlan" ADD CONSTRAINT "SocialPostPlan_createdBy_User_id_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "WorkspaceOccasion" ADD CONSTRAINT "WorkspaceOccasion_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "SocialPostRecurrence" ADD CONSTRAINT "SocialPostRecurrence_ai_fields_check" CHECK ("mode" = 'copy' OR ("aiTopic" IS NOT NULL AND char_length("aiTopic") <= 300 AND "aiSchedule" IS NOT NULL));