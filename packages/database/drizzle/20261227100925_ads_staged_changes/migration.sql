CREATE TABLE "AdsStagedChange" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"procedure" text NOT NULL,
	"category" text NOT NULL,
	"network" text NOT NULL,
	"level" text NOT NULL,
	"payload" jsonb NOT NULL,
	"previewBound" text,
	"fingerprint" text NOT NULL,
	"proposerKind" text NOT NULL,
	"proposerId" text NOT NULL,
	"proposerPersonId" text,
	"state" text NOT NULL,
	"deciderKind" text,
	"deciderId" text,
	"decidedAt" timestamp(6) with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"expiresAt" timestamp(6) with time zone NOT NULL,
	"resultRequestId" text,
	"resultCode" text,
	"result" jsonb
);
--> statement-breakpoint
ALTER TABLE "AdsSettings" ADD COLUMN "approvalRequiredFor" text[];--> statement-breakpoint
CREATE UNIQUE INDEX "AdsStagedChange_open_fingerprint_key" ON "AdsStagedChange" ("workspaceId","fingerprint") WHERE "state" IN ('pending', 'approving');--> statement-breakpoint
CREATE INDEX "AdsStagedChange_workspaceId_id_idx" ON "AdsStagedChange" ("workspaceId","id");--> statement-breakpoint
CREATE INDEX "AdsStagedChange_pending_expiresAt_idx" ON "AdsStagedChange" ("expiresAt") WHERE "state" = 'pending';--> statement-breakpoint
CREATE INDEX "AdsStagedChange_closed_updatedAt_idx" ON "AdsStagedChange" ("updatedAt") WHERE "state" NOT IN ('pending', 'approving');--> statement-breakpoint
CREATE INDEX "AdsStagedChange_approving_updatedAt_idx" ON "AdsStagedChange" ("updatedAt") WHERE "state" = 'approving';--> statement-breakpoint
ALTER TABLE "AdsStagedChange" ADD CONSTRAINT "AdsStagedChange_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;