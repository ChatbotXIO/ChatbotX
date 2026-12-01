-- Adds the delivery-claim columns, the manual-send columns (including the optional
-- Meta `custom_data.order_id`), the two partial indexes the housekeeping sweep reads
-- (stale `sending` leases by claimedAt, stranded `pending` rows by updatedAt) and the
-- guards to MetaCapiEvent. CREATE INDEX CONCURRENTLY cannot run in a transaction, so this
-- file runs unwrapped and every statement is re-runnable: each index is preceded
-- by a guard that drops a leftover INVALID build, constraints are added NOT VALID
-- (only when missing) and validated in a later statement, and VALIDATE
-- CONSTRAINT is a no-op once valid.
-- Lock waits are bounded only where a statement takes a lock that blocks writers: the
-- session lock_timeout covers the ADD COLUMN statements and is RESET before the first
-- index guard; each guard (plain DROP INDEX, ACCESS EXCLUSIVE) and each ADD CONSTRAINT
-- (SHARE ROW EXCLUSIVE) sets its own SET LOCAL lock_timeout inside its DO block. A
-- CREATE INDEX CONCURRENTLY takes no lock that blocks writers but waits for every older
-- transaction, so on a busy database it must run with no timeout (a timeout would fail
-- it on every rerun). VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE, which does not
-- block reads or writes, so it also runs with no timeout.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN IF NOT EXISTS "userData" jsonb;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN IF NOT EXISTS "createdById" bigint;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN IF NOT EXISTS "conversationId" bigint;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN IF NOT EXISTS "attempt" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN IF NOT EXISTS "claimToken" text;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN IF NOT EXISTS "claimedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" ADD COLUMN IF NOT EXISTS "orderId" text;--> statement-breakpoint
RESET lock_timeout;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_createdById_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_createdById_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_createdById_idx" ON "MetaCapiEvent" ("createdById") WHERE "createdById" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_conversationId_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_conversationId_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_conversationId_idx" ON "MetaCapiEvent" ("conversationId") WHERE "conversationId" IS NOT NULL;--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_sending_claimedAt_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_sending_claimedAt_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_sending_claimedAt_idx" ON "MetaCapiEvent" ("claimedAt") WHERE "capiStatus" = 'sending';--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MetaCapiEvent_pending_updatedAt_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MetaCapiEvent_pending_updatedAt_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MetaCapiEvent_pending_updatedAt_idx" ON "MetaCapiEvent" ("updatedAt") WHERE "capiStatus" = 'pending';--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'MetaCapiEvent_createdById_User_id_fkey'
      AND conrelid = '"MetaCapiEvent"'::regclass
  ) THEN
    ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_createdById_User_id_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_createdById_User_id_fkey";--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'MetaCapiEvent_conversationId_Conversation_id_fkey'
      AND conrelid = '"MetaCapiEvent"'::regclass
  ) THEN
    ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_conversationId_Conversation_id_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_conversationId_Conversation_id_fkey";--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'MetaCapiEvent_source_check'
      AND conrelid = '"MetaCapiEvent"'::regclass
  ) THEN
    ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_source_check" CHECK ("source" IN ('flowStep', 'triggerAction', 'manualTest', 'manual')) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_source_check";--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'MetaCapiEvent_capiStatus_check'
      AND conrelid = '"MetaCapiEvent"'::regclass
  ) THEN
    ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_capiStatus_check" CHECK ("capiStatus" IN ('pending', 'sending', 'sent', 'failed', 'skipped_no_scope', 'skipped_disconnected', 'skipped_no_identity')) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_capiStatus_check";--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'MetaCapiEvent_sending_requires_claim_check'
      AND conrelid = '"MetaCapiEvent"'::regclass
  ) THEN
    ALTER TABLE "MetaCapiEvent" ADD CONSTRAINT "MetaCapiEvent_sending_requires_claim_check" CHECK ("capiStatus" <> 'sending' OR ("claimToken" IS NOT NULL AND "claimedAt" IS NOT NULL)) NOT VALID;
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "MetaCapiEvent" VALIDATE CONSTRAINT "MetaCapiEvent_sending_requires_claim_check";
