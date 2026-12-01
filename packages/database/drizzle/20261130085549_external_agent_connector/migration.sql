SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "ExternalAgentConnectorStatus" AS ENUM('pending', 'active', 'failed', 'revoking');--> statement-breakpoint
CREATE TYPE "ExternalAgentProvider" AS ENUM('metaBusinessAgent');--> statement-breakpoint
CREATE TABLE "ExternalAgentConnector" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint,
	"provider" "ExternalAgentProvider" NOT NULL,
	"externalConnectorId" text,
	"dataScopes" text[] NOT NULL,
	"tokenHash" text NOT NULL CONSTRAINT "ExternalAgentConnector_tokenHash_key" UNIQUE,
	"tokenPrefix" text NOT NULL,
	"status" "ExternalAgentConnectorStatus" NOT NULL,
	"attemptRevision" integer NOT NULL,
	"connectedAt" timestamp(6) with time zone,
	"lastVerifiedAt" timestamp(6) with time zone,
	"lastFailedAt" timestamp(6) with time zone,
	"lastErrorCode" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ExternalAgentConnector_provider_inboxId_key" ON "ExternalAgentConnector" ("provider","inboxId") WHERE "inboxId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ExternalAgentConnector_provider_workspaceId_key" ON "ExternalAgentConnector" ("provider","workspaceId") WHERE "inboxId" IS NULL;--> statement-breakpoint
CREATE INDEX "ExternalAgentConnector_workspaceId_idx" ON "ExternalAgentConnector" ("workspaceId");--> statement-breakpoint
CREATE INDEX "ExternalAgentConnector_inboxId_idx" ON "ExternalAgentConnector" ("inboxId");--> statement-breakpoint
ALTER TABLE "ExternalAgentConnector" ADD CONSTRAINT "ExternalAgentConnector_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ExternalAgentConnector" ADD CONSTRAINT "ExternalAgentConnector_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "threadPreviousOwnerRole" text;