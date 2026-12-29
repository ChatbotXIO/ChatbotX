-- Release 1a, step 2 of 4. Creates the tables of the lead engine, all empty, and the one row of
-- "AdsLeadRollout" in mode 'legacy' (an empty table never authorises the new engine). Workspace tables
-- cascade from "Workspace"; "AdsLeadIdentity" and "AdsLeadErasure" deliberately have no foreign key
-- at all, so an automation delete, a contact delete or a workspace cascade never removes the proof
-- that a lead was erased (the workspace purge drains them explicitly). Nothing here is read or
-- written by the previous code. Re-runnable: every statement is idempotent.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
SET LOCAL statement_timeout = '60s';--> statement-breakpoint
SET LOCAL idle_in_transaction_session_timeout = '60s';--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadErasure" (
	"workspaceId" bigint,
	"network" text,
	"leadgenId" text,
	"erasedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "AdsLeadErasure_pkey" PRIMARY KEY("workspaceId","network","leadgenId")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadEvent" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"leadId" bigint NOT NULL,
	"kind" text NOT NULL,
	"version" integer NOT NULL,
	"payload" jsonb NOT NULL,
	"dispatchedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadExport" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"requestedByUserId" bigint,
	"status" text DEFAULT 'queued' NOT NULL,
	"filterShape" jsonb NOT NULL,
	"snapshotAt" timestamp(6) with time zone NOT NULL,
	"storageKey" text,
	"rowCount" integer,
	"expiresAt" timestamp(6) with time zone,
	"invalidatedAt" timestamp(6) with time zone,
	"failureReason" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadIdentity" (
	"workspaceId" bigint,
	"network" text,
	"leadgenId" text,
	"contactId" bigint,
	"firstSeenAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "AdsLeadIdentity_pkey" PRIMARY KEY("workspaceId","network","leadgenId","contactId")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadMappingOp" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"leadId" bigint NOT NULL,
	"fieldKey" text NOT NULL,
	"appliedAt" timestamp(6) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadRequest" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"actorScope" text NOT NULL,
	"procedure" text NOT NULL,
	"idempotencyKey" text NOT NULL,
	"inputFingerprint" text NOT NULL,
	"leadId" bigint,
	"result" jsonb
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadRollout" (
	"id" integer PRIMARY KEY DEFAULT 1,
	"mode" text DEFAULT 'legacy' NOT NULL,
	"quietUntil" timestamp(6) with time zone,
	"hold" boolean DEFAULT false NOT NULL,
	"holdReason" text,
	"everEnabledAt" timestamp(6) with time zone,
	"firstProtocol1At" timestamp(6) with time zone,
	"capabilities" jsonb DEFAULT '{"receiptAcceptance":1,"processing":1,"maintenance":1}' NOT NULL,
	"backfillCursor" bigint,
	"backfillLeaseUntil" timestamp(6) with time zone,
	"backfillToken" text,
	"backfillDoneAt" timestamp(6) with time zone,
	"identityBackfillDoneAt" timestamp(6) with time zone,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "AdsLeadRollout_singleton_check" CHECK ("id" = 1)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadRolloutNode" (
	"nodeId" text PRIMARY KEY,
	"kind" text NOT NULL,
	"protocol" integer NOT NULL,
	"build" text,
	"processId" text NOT NULL,
	"scannerReady" boolean DEFAULT false NOT NULL,
	"lastSeen" timestamp(6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadStatusChange" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"leadId" bigint NOT NULL,
	"fromStatus" text NOT NULL,
	"toStatus" text NOT NULL,
	"version" integer NOT NULL,
	"via" text NOT NULL,
	"actorUserId" bigint
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadSyncState" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" text NOT NULL,
	"scopeKey" text NOT NULL,
	"formKey" text NOT NULL,
	"coverageWatermark" timestamp(6) with time zone,
	"lastSeenAt" timestamp(6) with time zone,
	"lastFailureAt" timestamp(6) with time zone,
	"failureReason" text,
	"cooldownUntil" timestamp(6) with time zone,
	"leaseUntil" timestamp(6) with time zone,
	"leaseToken" text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "AdsLeadTestIntent" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" text NOT NULL,
	"formKey" text NOT NULL,
	"leadgenId" text,
	"createdByUserId" bigint,
	"resolvedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "AdsLeadEvent_leadId_kind_version_key" ON "AdsLeadEvent" ("leadId","kind","version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdsLeadEvent_workspaceId_idx" ON "AdsLeadEvent" ("workspaceId");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdsLeadEvent_undispatched_idx" ON "AdsLeadEvent" ("id") WHERE "dispatchedAt" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdsLeadExport_workspaceId_createdAt_idx" ON "AdsLeadExport" ("workspaceId","createdAt" DESC NULLS LAST);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdsLeadIdentity_contactId_idx" ON "AdsLeadIdentity" ("contactId");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "AdsLeadMappingOp_leadId_fieldKey_key" ON "AdsLeadMappingOp" ("leadId","fieldKey");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdsLeadMappingOp_workspaceId_idx" ON "AdsLeadMappingOp" ("workspaceId");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "AdsLeadRequest_workspaceId_actor_procedure_key_key" ON "AdsLeadRequest" ("workspaceId","actorScope","procedure","idempotencyKey");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdsLeadRolloutNode_lastSeen_idx" ON "AdsLeadRolloutNode" ("lastSeen");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdsLeadStatusChange_workspaceId_idx" ON "AdsLeadStatusChange" ("workspaceId");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdsLeadStatusChange_leadId_version_idx" ON "AdsLeadStatusChange" ("leadId","version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "AdsLeadSyncState_workspaceId_scope_form_key" ON "AdsLeadSyncState" ("workspaceId","network","scopeKey","formKey");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "AdsLeadTestIntent_workspaceId_idx" ON "AdsLeadTestIntent" ("workspaceId");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "AdsLeadTestIntent_workspaceId_network_leadgenId_key" ON "AdsLeadTestIntent" ("workspaceId","network","leadgenId") WHERE "leadgenId" IS NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadEvent_workspaceId_Workspace_id_fkey' AND conrelid = to_regclass('"AdsLeadEvent"')) THEN
    ALTER TABLE "AdsLeadEvent" ADD CONSTRAINT "AdsLeadEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadEvent_leadId_FacebookLeadAdsLead_id_fkey' AND conrelid = to_regclass('"AdsLeadEvent"')) THEN
    ALTER TABLE "AdsLeadEvent" ADD CONSTRAINT "AdsLeadEvent_leadId_FacebookLeadAdsLead_id_fkey" FOREIGN KEY ("leadId") REFERENCES "FacebookLeadAdsLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadExport_workspaceId_Workspace_id_fkey' AND conrelid = to_regclass('"AdsLeadExport"')) THEN
    ALTER TABLE "AdsLeadExport" ADD CONSTRAINT "AdsLeadExport_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadMappingOp_workspaceId_Workspace_id_fkey' AND conrelid = to_regclass('"AdsLeadMappingOp"')) THEN
    ALTER TABLE "AdsLeadMappingOp" ADD CONSTRAINT "AdsLeadMappingOp_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadMappingOp_leadId_FacebookLeadAdsLead_id_fkey' AND conrelid = to_regclass('"AdsLeadMappingOp"')) THEN
    ALTER TABLE "AdsLeadMappingOp" ADD CONSTRAINT "AdsLeadMappingOp_leadId_FacebookLeadAdsLead_id_fkey" FOREIGN KEY ("leadId") REFERENCES "FacebookLeadAdsLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadRequest_workspaceId_Workspace_id_fkey' AND conrelid = to_regclass('"AdsLeadRequest"')) THEN
    ALTER TABLE "AdsLeadRequest" ADD CONSTRAINT "AdsLeadRequest_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadStatusChange_workspaceId_Workspace_id_fkey' AND conrelid = to_regclass('"AdsLeadStatusChange"')) THEN
    ALTER TABLE "AdsLeadStatusChange" ADD CONSTRAINT "AdsLeadStatusChange_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadStatusChange_leadId_FacebookLeadAdsLead_id_fkey' AND conrelid = to_regclass('"AdsLeadStatusChange"')) THEN
    ALTER TABLE "AdsLeadStatusChange" ADD CONSTRAINT "AdsLeadStatusChange_leadId_FacebookLeadAdsLead_id_fkey" FOREIGN KEY ("leadId") REFERENCES "FacebookLeadAdsLead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadSyncState_workspaceId_Workspace_id_fkey' AND conrelid = to_regclass('"AdsLeadSyncState"')) THEN
    ALTER TABLE "AdsLeadSyncState" ADD CONSTRAINT "AdsLeadSyncState_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AdsLeadTestIntent_workspaceId_Workspace_id_fkey' AND conrelid = to_regclass('"AdsLeadTestIntent"')) THEN
    ALTER TABLE "AdsLeadTestIntent" ADD CONSTRAINT "AdsLeadTestIntent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
--> statement-breakpoint
INSERT INTO "AdsLeadRollout" ("id", "mode") VALUES (1, 'legacy') ON CONFLICT ("id") DO NOTHING;
