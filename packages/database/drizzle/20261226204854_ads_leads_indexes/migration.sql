-- Release 1a, step 4 of 4. The indexes of "FacebookLeadAdsLead". CREATE INDEX CONCURRENTLY cannot run in a
-- transaction, so this file runs unwrapped (statement by statement), is last in the manifest so a retry
-- never batches transactional DDL after it, and every statement is re-runnable. A build that failed midway
-- leaves an INVALID index that IF NOT EXISTS would skip, so an invalid one is dropped first; a valid one
-- is kept. No existing row satisfies the two unique predicates (no row is a receipt-engine row or a
-- conversation lead yet), so a build cannot fail on history; it still scans the table and waits for older
-- transactions, without blocking reads or writes. The invalid-index cleanup is the one step that needs
-- an exclusive lock, so it runs under a 5 second lock_timeout.
DO $$
BEGIN
  -- DROP INDEX takes ACCESS EXCLUSIVE on the table: give up fast instead of queueing behind a
  -- long reader, which would block every other query on the table. A retry tries again.
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"FacebookLeadAdsLead_identity_key"') AND NOT indisvalid) THEN
    DROP INDEX "FacebookLeadAdsLead_identity_key";
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "FacebookLeadAdsLead_identity_key" ON "FacebookLeadAdsLead" ("workspaceId","network","leadgenId") WHERE "workspaceId" IS NOT NULL AND "state" <> 'legacy';
--> statement-breakpoint
DO $$
BEGIN
  -- DROP INDEX takes ACCESS EXCLUSIVE on the table: give up fast instead of queueing behind a
  -- long reader, which would block every other query on the table. A retry tries again.
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"FacebookLeadAdsLead_conversation_open_key"') AND NOT indisvalid) THEN
    DROP INDEX "FacebookLeadAdsLead_conversation_open_key";
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "FacebookLeadAdsLead_conversation_open_key" ON "FacebookLeadAdsLead" ("workspaceId","contactId","conversationRef","touchKey") WHERE "source" = 'conversation' AND "closedAt" IS NULL;
--> statement-breakpoint
DO $$
BEGIN
  -- DROP INDEX takes ACCESS EXCLUSIVE on the table: give up fast instead of queueing behind a
  -- long reader, which would block every other query on the table. A retry tries again.
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"FacebookLeadAdsLead_workspace_submitted_idx"') AND NOT indisvalid) THEN
    DROP INDEX "FacebookLeadAdsLead_workspace_submitted_idx";
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "FacebookLeadAdsLead_workspace_submitted_idx" ON "FacebookLeadAdsLead" ("workspaceId","submittedAt" DESC NULLS LAST,"id");
--> statement-breakpoint
DO $$
BEGIN
  -- DROP INDEX takes ACCESS EXCLUSIVE on the table: give up fast instead of queueing behind a
  -- long reader, which would block every other query on the table. A retry tries again.
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"FacebookLeadAdsLead_workspace_status_idx"') AND NOT indisvalid) THEN
    DROP INDEX "FacebookLeadAdsLead_workspace_status_idx";
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "FacebookLeadAdsLead_workspace_status_idx" ON "FacebookLeadAdsLead" ("workspaceId","status","submittedAt" DESC NULLS LAST);
--> statement-breakpoint
DO $$
BEGIN
  -- DROP INDEX takes ACCESS EXCLUSIVE on the table: give up fast instead of queueing behind a
  -- long reader, which would block every other query on the table. A retry tries again.
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"FacebookLeadAdsLead_scan_idx"') AND NOT indisvalid) THEN
    DROP INDEX "FacebookLeadAdsLead_scan_idx";
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "FacebookLeadAdsLead_scan_idx" ON "FacebookLeadAdsLead" ("state","nextAttemptAt") WHERE "state" IN ('received', 'processing', 'partial', 'failed');
--> statement-breakpoint
DO $$
BEGIN
  -- DROP INDEX takes ACCESS EXCLUSIVE on the table: give up fast instead of queueing behind a
  -- long reader, which would block every other query on the table. A retry tries again.
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"FacebookLeadAdsLead_workspace_null_idx"') AND NOT indisvalid) THEN
    DROP INDEX "FacebookLeadAdsLead_workspace_null_idx";
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "FacebookLeadAdsLead_workspace_null_idx" ON "FacebookLeadAdsLead" ("id") WHERE "workspaceId" IS NULL;
