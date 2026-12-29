CREATE TABLE "AdsChange" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"requestId" bigint NOT NULL,
	"rowIndex" integer NOT NULL,
	"network" text NOT NULL,
	"adAccountKey" text,
	"level" text NOT NULL,
	"objectKey" text NOT NULL,
	"field" text NOT NULL,
	"expected" text,
	"target" text,
	"observed" text,
	"observedEffective" text,
	"retryAfterSeconds" integer,
	"state" text NOT NULL,
	"code" text,
	"effectiveAt" timestamp(6) with time zone,
	"vendorTaskId" text,
	"vendorRequestId" text
);
--> statement-breakpoint
CREATE TABLE "AdsChangeRequest" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"actorKind" text NOT NULL,
	"actorId" text NOT NULL,
	"procedure" text NOT NULL,
	"idempotencyKey" text,
	"fingerprint" text NOT NULL,
	"state" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"payload" jsonb NOT NULL,
	"result" jsonb,
	"finishedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "AdsChange_requestId_rowIndex_key" ON "AdsChange" ("requestId","rowIndex");--> statement-breakpoint
CREATE INDEX "AdsChange_workspaceId_object_id_idx" ON "AdsChange" ("workspaceId","network","objectKey","id");--> statement-breakpoint
CREATE INDEX "AdsChange_workspaceId_id_idx" ON "AdsChange" ("workspaceId","id");--> statement-breakpoint
CREATE UNIQUE INDEX "AdsChangeRequest_scope_key_key" ON "AdsChangeRequest" ("workspaceId","actorKind","actorId","procedure","idempotencyKey");--> statement-breakpoint
CREATE INDEX "AdsChangeRequest_workspaceId_createdAt_idx" ON "AdsChangeRequest" ("workspaceId","createdAt");--> statement-breakpoint
CREATE INDEX "AdsChangeRequest_open_idx" ON "AdsChangeRequest" ("state","updatedAt") WHERE "state" <> 'done';--> statement-breakpoint
CREATE INDEX "AdsChangeRequest_finishedAt_idx" ON "AdsChangeRequest" ("finishedAt") WHERE "finishedAt" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "AdsChange" ADD CONSTRAINT "AdsChange_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsChange" ADD CONSTRAINT "AdsChange_requestId_AdsChangeRequest_id_fkey" FOREIGN KEY ("requestId") REFERENCES "AdsChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsChangeRequest" ADD CONSTRAINT "AdsChangeRequest_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;