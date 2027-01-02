CREATE TYPE "conversationIntelligenceJobState" AS ENUM('pending', 'running', 'completed', 'failed', 'disabled', 'invalidated');--> statement-breakpoint
CREATE TYPE "conversationIntelligenceReason" AS ENUM('disabled', 'empty', 'sourceUnavailable', 'modelUnavailable', 'quotaExceeded', 'attemptBudgetExhausted', 'dailyLimit', 'invalidOutput', 'providerError', 'recoveryPending', 'conflict');--> statement-breakpoint
CREATE TYPE "conversationIntelligenceReasoning" AS ENUM('none', 'low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "customerCommitmentState" AS ENUM('PENDING', 'VERIFIED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "customerIssueEventType" AS ENUM('DETECTED', 'CORRECT', 'REOPEN', 'MERGE', 'SPLIT', 'MOVE', 'REVIEW', 'VERIFY', 'REOPEN_COMMITMENT');--> statement-breakpoint
CREATE TYPE "customerIssueOutcome" AS ENUM('RESOLVED', 'PARTIALLY_RESOLVED', 'UNRESOLVED', 'WAITING_CUSTOMER', 'WAITING_BUSINESS', 'ABANDONED', 'UNKNOWN');--> statement-breakpoint
CREATE TYPE "customerIssuePriority" AS ENUM('URGENT', 'HIGH', 'MEDIUM', 'LOW', 'NONE');--> statement-breakpoint
CREATE TYPE "customerIssueResolutionSource" AS ENUM('AI_INFERRED', 'CUSTOMER_CONFIRMED', 'HUMAN_CONFIRMED');--> statement-breakpoint
CREATE TYPE "customerIssueState" AS ENUM('OPEN', 'CLOSED');--> statement-breakpoint
CREATE TABLE "ConversationAnalysis" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"episodeId" bigint NOT NULL,
	"sourceRevision" integer NOT NULL,
	"settingsVersion" integer NOT NULL,
	"versionNo" integer NOT NULL,
	"schemaVersion" integer DEFAULT 1 NOT NULL,
	"promptVersion" integer DEFAULT 1 NOT NULL,
	"contentLanguage" text NOT NULL,
	"details" jsonb,
	"output" jsonb NOT NULL,
	"sources" jsonb NOT NULL,
	"coverage" jsonb NOT NULL,
	"model" text NOT NULL,
	"triggerOrigin" text NOT NULL,
	"requestedBy" text,
	"operationId" text NOT NULL,
	"usage" jsonb NOT NULL,
	"analyzedAt" timestamp(6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ConversationEpisode" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"conversationId" bigint NOT NULL,
	"contactId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"activationVersion" integer NOT NULL,
	"activationStartedAt" timestamp(6) with time zone NOT NULL,
	"startedAt" timestamp(6) with time zone NOT NULL,
	"lastEligibleAt" timestamp(6) with time zone NOT NULL,
	"closedAt" timestamp(6) with time zone,
	"closeReason" text,
	"sourceRevision" integer DEFAULT 1 NOT NULL,
	"settingsVersion" integer NOT NULL,
	"eligibleMessageCount" integer DEFAULT 0 NOT NULL,
	"sources" jsonb NOT NULL,
	"autoDueAt" timestamp(6) with time zone NOT NULL,
	"dueAt" timestamp(6) with time zone NOT NULL,
	"jobState" "conversationIntelligenceJobState" DEFAULT 'pending'::"conversationIntelligenceJobState" NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"processingSnapshot" jsonb,
	"manualRequest" jsonb,
	"latestAnalysisId" bigint,
	"attentionPriority" "customerIssuePriority",
	"errorCode" "conversationIntelligenceReason"
);
--> statement-breakpoint
CREATE TABLE "ConversationIntelligenceReportLayout" (
	"workspaceId" bigint PRIMARY KEY,
	"order" jsonb NOT NULL,
	"hidden" jsonb NOT NULL,
	"colors" jsonb NOT NULL,
	"version" integer NOT NULL,
	"updatedById" bigint,
	"updatedAt" timestamp(6) with time zone NOT NULL,
	CONSTRAINT "ConversationIntelligenceReportLayout_version_positive" CHECK ("version" > 0)
);
--> statement-breakpoint
CREATE TABLE "ConversationIntelligenceSetting" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"enabledAt" timestamp(6) with time zone,
	"activationVersion" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"idleSeconds" integer DEFAULT 600 NOT NULL,
	"intents" jsonb NOT NULL,
	"intentDefaultsVersion" integer DEFAULT 1 NOT NULL,
	"orderedModels" jsonb NOT NULL,
	"retentionCursor" bigint,
	"reconciledAt" timestamp(6) with time zone,
	"reasoning" "conversationIntelligenceReasoning" DEFAULT 'low'::"conversationIntelligenceReasoning" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "CustomerCommitment" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"issueId" bigint,
	"episodeId" bigint NOT NULL,
	"analysisId" bigint,
	"candidateKey" text NOT NULL,
	"description" text NOT NULL,
	"responsibleParty" text,
	"dueAt" timestamp(6) with time zone,
	"refs" jsonb NOT NULL,
	"state" "customerCommitmentState" DEFAULT 'PENDING'::"customerCommitmentState" NOT NULL,
	"verifiedAt" timestamp(6) with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "CustomerCommitment_version_positive" CHECK ("version" > 0),
	CONSTRAINT "CustomerCommitment_verified_at" CHECK (("state" = 'VERIFIED') = ("verifiedAt" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "CustomerIssueEvent" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"issueId" bigint,
	"commitmentId" bigint,
	"type" "customerIssueEventType" NOT NULL,
	"operationId" text NOT NULL,
	"actor" text NOT NULL,
	"reason" text NOT NULL,
	"payload" jsonb NOT NULL,
	CONSTRAINT "CustomerIssueEvent_source_required" CHECK ("issueId" IS NOT NULL OR ("type" IN ('VERIFY', 'REOPEN_COMMITMENT') AND "commitmentId" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "CustomerIssue" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"contactId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"title" text NOT NULL,
	"intent" text NOT NULL,
	"businessKey" text,
	"canonicalId" bigint,
	"state" "customerIssueState" DEFAULT 'OPEN'::"customerIssueState" NOT NULL,
	"outcome" "customerIssueOutcome" DEFAULT 'UNKNOWN'::"customerIssueOutcome" NOT NULL,
	"priority" "customerIssuePriority" DEFAULT 'NONE'::"customerIssuePriority" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"firstReportedAt" timestamp(6) with time zone NOT NULL,
	"firstResolvedAt" timestamp(6) with time zone,
	"resolutionSource" "customerIssueResolutionSource",
	"manualState" "customerIssueState",
	"manualOutcome" "customerIssueOutcome",
	"manualPriority" "customerIssuePriority",
	"manualOverrideAt" timestamp(6) with time zone,
	CONSTRAINT "CustomerIssue_version_positive" CHECK ("version" > 0),
	CONSTRAINT "CustomerIssue_not_self_alias" CHECK ("canonicalId" IS NULL OR "canonicalId" <> "id")
);
--> statement-breakpoint
CREATE TABLE "CustomerIssueOccurrence" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"issueId" bigint NOT NULL,
	"episodeId" bigint NOT NULL,
	"analysisId" bigint NOT NULL,
	"candidateKey" text NOT NULL,
	"refs" jsonb NOT NULL,
	"outcome" "customerIssueOutcome" NOT NULL,
	"priority" "customerIssuePriority" NOT NULL,
	"customerConfirmed" boolean NOT NULL,
	"proposedIssueId" bigint,
	"reviewVersion" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "CustomerIssueOccurrence_version_positive" CHECK ("reviewVersion" > 0)
);
--> statement-breakpoint
ALTER TABLE "WhatsappCall" ADD COLUMN "aiSummaryGeneration" jsonb;--> statement-breakpoint
CREATE INDEX "ConversationAnalysis_workspaceId_idx" ON "ConversationAnalysis" ("workspaceId","analyzedAt");--> statement-breakpoint
CREATE INDEX "ConversationAnalysis_episodeId_idx" ON "ConversationAnalysis" ("episodeId");--> statement-breakpoint
CREATE UNIQUE INDEX "ConversationAnalysis_tuple_key" ON "ConversationAnalysis" ("workspaceId","episodeId","sourceRevision","settingsVersion");--> statement-breakpoint
CREATE UNIQUE INDEX "ConversationAnalysis_version_key" ON "ConversationAnalysis" ("episodeId","versionNo");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_workspaceId_idx" ON "ConversationEpisode" ("workspaceId");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_conversationId_idx" ON "ConversationEpisode" ("conversationId","startedAt","id");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_contactId_idx" ON "ConversationEpisode" ("contactId");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_inboxId_idx" ON "ConversationEpisode" ("inboxId");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_dueAt_idx" ON "ConversationEpisode" ("jobState","dueAt","id");--> statement-breakpoint
CREATE INDEX "ConversationEpisode_attention_idx" ON "ConversationEpisode" ("workspaceId","conversationId") WHERE "attentionPriority" IS NOT NULL AND "latestAnalysisId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ConversationEpisode_open_key" ON "ConversationEpisode" ("workspaceId","conversationId") WHERE "closedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "ConversationIntelligenceReportLayout_updatedById_idx" ON "ConversationIntelligenceReportLayout" ("updatedById") WHERE "updatedById" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ConversationIntelligenceSetting_workspaceId_key" ON "ConversationIntelligenceSetting" ("workspaceId");--> statement-breakpoint
CREATE INDEX "CustomerCommitment_workspaceId_idx" ON "CustomerCommitment" ("workspaceId","createdAt");--> statement-breakpoint
CREATE INDEX "CustomerCommitment_verified_idx" ON "CustomerCommitment" ("workspaceId","verifiedAt") WHERE "verifiedAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "CustomerCommitment_pending_idx" ON "CustomerCommitment" ("workspaceId","dueAt") WHERE "state" = 'PENDING';--> statement-breakpoint
CREATE INDEX "CustomerCommitment_issueId_idx" ON "CustomerCommitment" ("issueId");--> statement-breakpoint
CREATE INDEX "CustomerCommitment_episodeId_idx" ON "CustomerCommitment" ("episodeId");--> statement-breakpoint
CREATE INDEX "CustomerCommitment_analysisId_idx" ON "CustomerCommitment" ("analysisId") WHERE "analysisId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "CustomerCommitment_candidate_key" ON "CustomerCommitment" ("episodeId","candidateKey");--> statement-breakpoint
CREATE INDEX "CustomerIssueEvent_workspaceId_idx" ON "CustomerIssueEvent" ("workspaceId","createdAt");--> statement-breakpoint
CREATE INDEX "CustomerIssueEvent_issueId_idx" ON "CustomerIssueEvent" ("issueId");--> statement-breakpoint
CREATE INDEX "CustomerIssueEvent_commitmentId_idx" ON "CustomerIssueEvent" ("commitmentId");--> statement-breakpoint
CREATE UNIQUE INDEX "CustomerIssueEvent_operation_key" ON "CustomerIssueEvent" ("workspaceId","operationId");--> statement-breakpoint
CREATE INDEX "CustomerIssue_workspaceId_idx" ON "CustomerIssue" ("workspaceId","firstReportedAt");--> statement-breakpoint
CREATE INDEX "CustomerIssue_resolved_idx" ON "CustomerIssue" ("workspaceId","firstResolvedAt") WHERE "firstResolvedAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "CustomerIssue_open_idx" ON "CustomerIssue" ("workspaceId") WHERE "state" = 'OPEN';--> statement-breakpoint
CREATE INDEX "CustomerIssue_contactId_idx" ON "CustomerIssue" ("contactId");--> statement-breakpoint
CREATE INDEX "CustomerIssue_inboxId_idx" ON "CustomerIssue" ("inboxId");--> statement-breakpoint
CREATE INDEX "CustomerIssue_canonicalId_idx" ON "CustomerIssue" ("canonicalId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_workspaceId_idx" ON "CustomerIssueOccurrence" ("workspaceId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_issueId_idx" ON "CustomerIssueOccurrence" ("issueId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_episodeId_idx" ON "CustomerIssueOccurrence" ("episodeId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_analysisId_idx" ON "CustomerIssueOccurrence" ("analysisId");--> statement-breakpoint
CREATE INDEX "CustomerIssueOccurrence_proposedIssueId_idx" ON "CustomerIssueOccurrence" ("proposedIssueId");--> statement-breakpoint
CREATE UNIQUE INDEX "CustomerIssueOccurrence_candidate_key" ON "CustomerIssueOccurrence" ("episodeId","candidateKey");--> statement-breakpoint
ALTER TABLE "ConversationAnalysis" ADD CONSTRAINT "ConversationAnalysis_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationAnalysis" ADD CONSTRAINT "ConversationAnalysis_episodeId_ConversationEpisode_id_fkey" FOREIGN KEY ("episodeId") REFERENCES "ConversationEpisode"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationEpisode" ADD CONSTRAINT "ConversationEpisode_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationEpisode" ADD CONSTRAINT "ConversationEpisode_conversationId_Conversation_id_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationEpisode" ADD CONSTRAINT "ConversationEpisode_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationEpisode" ADD CONSTRAINT "ConversationEpisode_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationIntelligenceReportLayout" ADD CONSTRAINT "ConversationIntelligenceReportLayout_ZBpjLI5LvlV9_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversationIntelligenceReportLayout" ADD CONSTRAINT "ConversationIntelligenceReportLayout_updatedById_User_id_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "ConversationIntelligenceSetting" ADD CONSTRAINT "ConversationIntelligenceSetting_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_issueId_CustomerIssue_id_fkey" FOREIGN KEY ("issueId") REFERENCES "CustomerIssue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_episodeId_ConversationEpisode_id_fkey" FOREIGN KEY ("episodeId") REFERENCES "ConversationEpisode"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerCommitment" ADD CONSTRAINT "CustomerCommitment_analysisId_ConversationAnalysis_id_fkey" FOREIGN KEY ("analysisId") REFERENCES "ConversationAnalysis"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "CustomerIssueEvent" ADD CONSTRAINT "CustomerIssueEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueEvent" ADD CONSTRAINT "CustomerIssueEvent_issueId_CustomerIssue_id_fkey" FOREIGN KEY ("issueId") REFERENCES "CustomerIssue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueEvent" ADD CONSTRAINT "CustomerIssueEvent_commitmentId_CustomerCommitment_id_fkey" FOREIGN KEY ("commitmentId") REFERENCES "CustomerCommitment"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssue" ADD CONSTRAINT "CustomerIssue_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssue" ADD CONSTRAINT "CustomerIssue_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssue" ADD CONSTRAINT "CustomerIssue_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueOccurrence" ADD CONSTRAINT "CustomerIssueOccurrence_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueOccurrence" ADD CONSTRAINT "CustomerIssueOccurrence_issueId_CustomerIssue_id_fkey" FOREIGN KEY ("issueId") REFERENCES "CustomerIssue"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueOccurrence" ADD CONSTRAINT "CustomerIssueOccurrence_episodeId_ConversationEpisode_id_fkey" FOREIGN KEY ("episodeId") REFERENCES "ConversationEpisode"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "CustomerIssueOccurrence" ADD CONSTRAINT "CustomerIssueOccurrence_analysisId_ConversationAnalysis_id_fkey" FOREIGN KEY ("analysisId") REFERENCES "ConversationAnalysis"("id") ON DELETE CASCADE;