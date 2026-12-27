CREATE TABLE "AdsCreateRequest" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"kind" text NOT NULL,
	"actorKind" text NOT NULL,
	"actorId" text NOT NULL,
	"idempotencyKey" text NOT NULL,
	"fingerprint" text NOT NULL,
	"network" text NOT NULL,
	"adAccountKey" text NOT NULL,
	"connectionKind" text NOT NULL,
	"connectionId" text NOT NULL,
	"state" text NOT NULL,
	"payload" jsonb NOT NULL,
	"result" jsonb,
	"dispatchCount" integer DEFAULT 0 NOT NULL,
	"dispatchedAt" timestamp(6) with time zone,
	"nextRunAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"leaseToken" text,
	"leaseUntil" timestamp(6) with time zone,
	"pollingStartedAt" timestamp(6) with time zone,
	"pollCount" integer DEFAULT 0 NOT NULL,
	"finishedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "AdsCreateStep" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"requestId" bigint NOT NULL,
	"stepIndex" integer NOT NULL,
	"parentStepIndex" integer,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"state" text NOT NULL,
	"ownership" text NOT NULL,
	"vendorObjectId" text,
	"resources" jsonb DEFAULT '[]' NOT NULL,
	"payload" jsonb NOT NULL,
	"code" text,
	"emptyReads" integer DEFAULT 0 NOT NULL,
	"firstSentAt" timestamp(6) with time zone,
	"lastReadAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "AdsSpendCommitment" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" text NOT NULL,
	"adAccountKey" text NOT NULL,
	"resourceKey" text NOT NULL,
	"budgetKind" text,
	"currency" text NOT NULL,
	"dailyMinor" bigint NOT NULL,
	"source" text NOT NULL,
	"state" text NOT NULL,
	"requestId" bigint,
	"stepIndex" integer,
	"committedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"releasedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "AdsCreateRequest_scope_key_key" ON "AdsCreateRequest" ("workspaceId","actorKind","actorId","kind","idempotencyKey");--> statement-breakpoint
CREATE INDEX "AdsCreateRequest_workspaceId_createdAt_idx" ON "AdsCreateRequest" ("workspaceId","createdAt");--> statement-breakpoint
CREATE INDEX "AdsCreateRequest_due_idx" ON "AdsCreateRequest" ("nextRunAt","id") WHERE "state" IN ('queued', 'running');--> statement-breakpoint
CREATE INDEX "AdsCreateRequest_finishedAt_idx" ON "AdsCreateRequest" ("finishedAt") WHERE "finishedAt" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "AdsCreateStep_requestId_stepIndex_key" ON "AdsCreateStep" ("requestId","stepIndex");--> statement-breakpoint
CREATE INDEX "AdsCreateStep_workspaceId_idx" ON "AdsCreateStep" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "AdsSpendCommitment_resource_source_key" ON "AdsSpendCommitment" ("workspaceId","network","adAccountKey","resourceKey","source");--> statement-breakpoint
CREATE INDEX "AdsSpendCommitment_window_idx" ON "AdsSpendCommitment" ("workspaceId","currency","committedAt") WHERE "state" <> 'released';--> statement-breakpoint
CREATE INDEX "AdsSpendCommitment_requestId_idx" ON "AdsSpendCommitment" ("requestId");--> statement-breakpoint
ALTER TABLE "AdsCreateRequest" ADD CONSTRAINT "AdsCreateRequest_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsCreateStep" ADD CONSTRAINT "AdsCreateStep_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsCreateStep" ADD CONSTRAINT "AdsCreateStep_requestId_AdsCreateRequest_id_fkey" FOREIGN KEY ("requestId") REFERENCES "AdsCreateRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsSpendCommitment" ADD CONSTRAINT "AdsSpendCommitment_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsSpendCommitment" ADD CONSTRAINT "AdsSpendCommitment_requestId_AdsCreateRequest_id_fkey" FOREIGN KEY ("requestId") REFERENCES "AdsCreateRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;