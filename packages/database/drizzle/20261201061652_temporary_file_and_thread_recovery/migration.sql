CREATE TYPE "aiReplyWatchOutcome" AS ENUM('pending', 'autoTaken', 'flagged');--> statement-breakpoint
CREATE TYPE "threadOwnerRoleSource" AS ENUM('metaEvent', 'ourAction', 'inferredLiveEveryone');--> statement-breakpoint
CREATE TYPE "TemporaryFilePurpose" AS ENUM('metaBusinessAgentKnowledge');--> statement-breakpoint
CREATE TYPE "TemporaryFileStatus" AS ENUM('awaitingUpload', 'queued', 'processing', 'outcomeUnknown', 'succeeded', 'failed', 'expired');--> statement-breakpoint
CREATE TABLE "TemporaryFile" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint,
	"createdByUserId" bigint,
	"purpose" "TemporaryFilePurpose" NOT NULL,
	"status" "TemporaryFileStatus" DEFAULT 'awaitingUpload'::"TemporaryFileStatus" NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"enqueueGeneration" integer DEFAULT 0 NOT NULL,
	"leaseExpiresAt" timestamp(6) with time zone,
	"nextActionAt" timestamp(6) with time zone,
	"errorCode" text,
	"finishedAt" timestamp(6) with time zone,
	"storagePath" text NOT NULL,
	"storageETag" text,
	"originalFileName" text NOT NULL,
	"mimeType" text NOT NULL,
	"sizeBytes" bigint NOT NULL,
	"verifiedAt" timestamp(6) with time zone,
	"presignExpiresAt" timestamp(6) with time zone NOT NULL,
	"storageFinalizeAfter" timestamp(6) with time zone NOT NULL,
	"storageCleanupAt" timestamp(6) with time zone,
	"storageDeletedAt" timestamp(6) with time zone,
	"deleteAfterAt" timestamp(6) with time zone,
	"destinationScopeKey" text,
	"destinationName" text,
	"externalId" text,
	"metadata" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "TemporaryFile_sizeBytes_check" CHECK ("sizeBytes" >= 0),
	CONSTRAINT "TemporaryFile_revision_check" CHECK ("revision" >= 0),
	CONSTRAINT "TemporaryFile_enqueueGeneration_check" CHECK ("enqueueGeneration" >= 0),
	CONSTRAINT "TemporaryFile_destination_pair_check" CHECK (("destinationScopeKey" IS NULL) = ("destinationName" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "threadOwnerRoleSource" "threadOwnerRoleSource";--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "threadOwnerRoleObservedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "threadRecovery" jsonb;--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "aiReplyWatchSince" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "aiReplyWatchMessageId" bigint;--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "aiReplyWatchGeneration" integer;--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "aiReplyWatchOutcome" "aiReplyWatchOutcome";--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "autoTakeSuspendedAt" timestamp(6) with time zone;--> statement-breakpoint
CREATE INDEX "TemporaryFile_workspaceId_id_idx" ON "TemporaryFile" ("workspaceId","id");--> statement-breakpoint
CREATE INDEX "TemporaryFile_inboxId_purpose_createdAt_id_idx" ON "TemporaryFile" ("inboxId","purpose","createdAt" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "TemporaryFile_unfinished_workspaceId_purpose_idx" ON "TemporaryFile" ("workspaceId","purpose") WHERE "status" IN ('awaitingUpload', 'queued', 'processing');--> statement-breakpoint
CREATE INDEX "TemporaryFile_workspaceId_purpose_externalId_idx" ON "TemporaryFile" ("workspaceId","purpose","externalId") WHERE "externalId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "TemporaryFile_orphaned_id_idx" ON "TemporaryFile" ("id") WHERE "inboxId" IS NULL AND "deleteAfterAt" IS NULL;--> statement-breakpoint
CREATE INDEX "TemporaryFile_createdByUserId_idx" ON "TemporaryFile" ("createdByUserId") WHERE "createdByUserId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "TemporaryFile_nextActionAt_id_idx" ON "TemporaryFile" ("nextActionAt","id") WHERE "nextActionAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "TemporaryFile_storageCleanupAt_id_idx" ON "TemporaryFile" ("storageCleanupAt","id") WHERE "storageDeletedAt" IS NULL AND "storageCleanupAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "TemporaryFile_deleteAfterAt_id_idx" ON "TemporaryFile" ("deleteAfterAt","id") WHERE "storageDeletedAt" IS NOT NULL AND "deleteAfterAt" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "TemporaryFile_destination_name_key" ON "TemporaryFile" ("workspaceId","purpose","destinationScopeKey","destinationName") WHERE "destinationScopeKey" IS NOT NULL AND "destinationName" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "TemporaryFile_storagePath_key" ON "TemporaryFile" ("storagePath");--> statement-breakpoint
ALTER TABLE "TemporaryFile" ADD CONSTRAINT "TemporaryFile_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "TemporaryFile" ADD CONSTRAINT "TemporaryFile_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "TemporaryFile" ADD CONSTRAINT "TemporaryFile_createdByUserId_User_id_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;