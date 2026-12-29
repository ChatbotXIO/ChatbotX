-- Release 1a, step 1 of 4. Adds the columns of the lead engine to "FacebookLeadAdsLead" and lets
-- "automationId" be NULL (a lead of the new engine keeps the automation it matched in
-- "matchedAutomationId", which has no foreign key). Every new column is NULL or has a constant
-- default, so on PostgreSQL 11+ this is a metadata-only change that rewrites nothing, and the
-- previous code keeps working: it writes none of them. One ALTER TABLE = one lock acquisition.
-- The conversation-lead columns are here too, so no later release needs a migration.
-- Re-runnable: columns use IF NOT EXISTS and the CHECK is added only when missing.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
SET LOCAL statement_timeout = '60s';--> statement-breakpoint
SET LOCAL idle_in_transaction_session_timeout = '60s';--> statement-breakpoint
ALTER TABLE "FacebookLeadAdsLead"
  ADD COLUMN IF NOT EXISTS "workspaceId" bigint,
  ADD COLUMN IF NOT EXISTS "network" text DEFAULT 'meta' NOT NULL,
  ADD COLUMN IF NOT EXISTS "source" text DEFAULT 'form' NOT NULL,
  ADD COLUMN IF NOT EXISTS "state" text DEFAULT 'legacy' NOT NULL,
  ADD COLUMN IF NOT EXISTS "engineProtocol" integer,
  ADD COLUMN IF NOT EXISTS "legacyDoneAt" timestamp(6) with time zone,
  ADD COLUMN IF NOT EXISTS "legacySupersededAt" timestamp(6) with time zone,
  ADD COLUMN IF NOT EXISTS "legacyHeartbeatAt" timestamp(6) with time zone,
  ADD COLUMN IF NOT EXISTS "matchedAutomationId" bigint,
  ADD COLUMN IF NOT EXISTS "submittedAt" timestamp(6) with time zone,
  ADD COLUMN IF NOT EXISTS "receivedAt" timestamp(6) with time zone,
  ADD COLUMN IF NOT EXISTS "answers" jsonb,
  ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'new' NOT NULL,
  ADD COLUMN IF NOT EXISTS "value" numeric(20,6),
  ADD COLUMN IF NOT EXISTS "currency" text,
  ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "isTest" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "testStatus" text,
  ADD COLUMN IF NOT EXISTS "recovered" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "erasedAt" timestamp(6) with time zone,
  ADD COLUMN IF NOT EXISTS "processingToken" text,
  ADD COLUMN IF NOT EXISTS "processingLeaseUntil" timestamp(6) with time zone,
  ADD COLUMN IF NOT EXISTS "nextAttemptAt" timestamp(6) with time zone,
  ADD COLUMN IF NOT EXISTS "attempts" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "failureClass" text,
  ADD COLUMN IF NOT EXISTS "failureReason" text,
  ADD COLUMN IF NOT EXISTS "steps" jsonb DEFAULT '{}' NOT NULL,
  ADD COLUMN IF NOT EXISTS "mappingVersion" integer,
  ADD COLUMN IF NOT EXISTS "consent" jsonb,
  ADD COLUMN IF NOT EXISTS "duplicateOf" bigint,
  ADD COLUMN IF NOT EXISTS "route" jsonb,
  ADD COLUMN IF NOT EXISTS "conversationRef" text,
  ADD COLUMN IF NOT EXISTS "touchKey" text,
  ADD COLUMN IF NOT EXISTS "occurrence" integer,
  ADD COLUMN IF NOT EXISTS "closedAt" timestamp(6) with time zone,
  ALTER COLUMN "automationId" DROP NOT NULL;--> statement-breakpoint
-- NOT VALID: enforced for every new row, never validated, so there is no scan under a heavy lock.
-- No existing row is a conversation lead.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'FacebookLeadAdsLead_conversation_parts_check'
      AND conrelid = to_regclass('"FacebookLeadAdsLead"')
  ) THEN
    ALTER TABLE "FacebookLeadAdsLead" ADD CONSTRAINT "FacebookLeadAdsLead_conversation_parts_check"
      CHECK ("source" <> 'conversation' OR ("conversationRef" IS NOT NULL AND "touchKey" IS NOT NULL AND "occurrence" IS NOT NULL)) NOT VALID;
  END IF;
END $$;
