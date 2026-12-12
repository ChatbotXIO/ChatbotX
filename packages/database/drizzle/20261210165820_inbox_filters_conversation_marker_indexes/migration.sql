-- Range-lookup indexes of the inbox date filters ("created" on the customer's first message, "updated" on a state or
-- tag change). None of them carries the inbox list order (lastActivityAt DESC, id DESC), so the planner cannot walk one
-- under LIMIT and filter the rest.
-- CONCURRENTLY cannot run in a transaction, so the migration runs unwrapped (same precedent as
-- 20261125025425_posts_concurrent_indexes). It is not atomic, so each statement is re-runnable: a build that failed
-- midway leaves an INVALID index that IF NOT EXISTS would skip, so the guard before each build drops it first.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Contact_workspaceId_tagsChangedAt_id_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Contact_workspaceId_tagsChangedAt_id_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Contact_workspaceId_tagsChangedAt_id_idx" ON "Contact" ("workspaceId","tagsChangedAt","id");
--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Conversation_workspaceId_firstCustomerMessageAt_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Conversation_workspaceId_firstCustomerMessageAt_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Conversation_workspaceId_firstCustomerMessageAt_idx" ON "Conversation" ("workspaceId","firstCustomerMessageAt");
--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Conversation_workspaceId_inboxStateChangedAt_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Conversation_workspaceId_inboxStateChangedAt_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Conversation_workspaceId_inboxStateChangedAt_idx" ON "Conversation" ("workspaceId","inboxStateChangedAt") WHERE "inboxStateChangedAt" IS NOT NULL;
--> statement-breakpoint
-- Merged in: review thread order indexes, then the lastActivityAt index rebuilt with NULLS LAST.
-- `kind=review` pages read every review thread of the workspace: the list sorts after joining each thread to its
-- contact (the `blockedAt IS NULL` filter), and an index on `(workspaceId, sourceId)` alone does not carry the
-- list order, so the sort could only run once every thread had been probed. Measured with the rendered list SQL on
-- 60k conversations, 5,000 of them review threads (`inbox-list-source-plan.test.ts` seed): 15,109-20,109 buffers per
-- page, ~15,000-20,000 of them `Contact_pkey` probes. These indexes carry each list order (`recentActivity` is
-- `lastActivityAt DESC NULLS LAST, id DESC`; `waitingLongest` is `contactRepliedAt, id`), so the nested loop walks
-- the threads already sorted and stops at the LIMIT: 157 buffers (recent activity), 156 (waiting longest), 190-257
-- (cursor pages 1,500 and 4,500 threads deep), 325 (a common recommendation). They also serve the review lookups by
-- `(workspaceId, sourceId)` (all filter on `workspaceId` and the same predicate), so no separate index is needed. Partial on the review predicate: writes to non-review conversations never touch them.
-- CONCURRENTLY cannot run in a transaction, so the migration runs unwrapped (same precedent as
-- 20261125025425_posts_concurrent_indexes). It is not atomic, so each statement is re-runnable: a build that
-- failed midway leaves an INVALID index that IF NOT EXISTS would skip, so the guard drops it first.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Conversation_workspaceId_lastActivityAt_id_review_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Conversation_workspaceId_lastActivityAt_id_review_idx";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Conversation_workspaceId_contactRepliedAt_id_review_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Conversation_workspaceId_contactRepliedAt_id_review_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Conversation_workspaceId_lastActivityAt_id_review_idx" ON "Conversation" ("workspaceId","lastActivityAt" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "sourceId" LIKE 'review:%';--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Conversation_workspaceId_contactRepliedAt_id_review_idx" ON "Conversation" ("workspaceId","contactRepliedAt","id") WHERE "sourceId" LIKE 'review:%';
--> statement-breakpoint
-- `Conversation_workspaceId_lastActivityAt_id_idx` was created by 20260610084543_drop_contact_last_activity_at
-- as ("workspaceId" ASC NULLS LAST, "lastActivityAt" DESC, "id" DESC). A bare DESC is NULLS FIRST in PostgreSQL,
-- while the schema and the snapshot chain say NULLS LAST (drizzle-kit records `nullsFirst: false` for a bare
-- `.desc()` but prints no NULLS clause), so the drift check cannot see it and a database built from the
-- schema differs from one that ran that migration. The inbox list order is `"lastActivityAt" DESC NULLS LAST,
-- "id" DESC NULLS LAST` (`inboxListOrderStrategies`); a planner only reads an index as sorted when every
-- column's direction AND null placement match the ORDER BY, so on a database that ran the old migration this
-- index cannot serve the list and every page sorts the whole workspace.
-- The index is rebuilt with the order the list uses, with no window without an index and no lock that blocks
-- reads or writes: the new index is built under a temporary name first (so the old one keeps serving until
-- the new one is valid), then the old one is dropped and the new one takes its name. Every statement is valid
-- on both states: a database whose index is already NULLS LAST (built from the schema) just rebuilds it once.
-- CONCURRENTLY cannot run in a transaction, so the migration runs unwrapped (same precedent as
-- 20261125025425_posts_concurrent_indexes). It is not atomic, so each statement is re-runnable: a
-- build that failed midway leaves an INVALID index that IF NOT EXISTS would skip, so the guard drops it
-- first; the drop and the rename are IF EXISTS, so a re-run after any step finishes the rest.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Conversation_workspaceId_lastActivityAt_id_nl_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Conversation_workspaceId_lastActivityAt_id_nl_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Conversation_workspaceId_lastActivityAt_id_nl_idx" ON "Conversation" ("workspaceId","lastActivityAt" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "Conversation_workspaceId_lastActivityAt_id_idx";--> statement-breakpoint
ALTER INDEX IF EXISTS "Conversation_workspaceId_lastActivityAt_id_nl_idx" RENAME TO "Conversation_workspaceId_lastActivityAt_id_idx";
