-- `kind=review` pages read every review thread of the workspace: the list sorts after joining each thread to its
-- contact (the `blockedAt IS NULL` filter), and `Conversation_workspaceId_sourceId_review_idx` does not carry the
-- list order, so the sort could only run once every thread had been probed. Measured with the rendered list SQL on
-- 60k conversations, 5,000 of them review threads (`inbox-list-source-plan.test.ts` seed): 15,109-20,109 buffers per
-- page, ~15,000-20,000 of them `Contact_pkey` probes. These indexes carry each list order (`recentActivity` is
-- `lastActivityAt DESC NULLS LAST, id DESC`; `waitingLongest` is `contactRepliedAt, id`), so the nested loop walks
-- the threads already sorted and stops at the LIMIT: 157 buffers (recent activity), 156 (waiting longest), 190-257
-- (cursor pages 1,500 and 4,500 threads deep), 325 (a common recommendation). They serve every query the old
-- `(workspaceId, sourceId)` index served (all filter on `workspaceId` and the same predicate), so it is dropped
-- after they exist. Partial on the review predicate: writes to non-review conversations never touch them.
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
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Conversation_workspaceId_contactRepliedAt_id_review_idx" ON "Conversation" ("workspaceId","contactRepliedAt","id") WHERE "sourceId" LIKE 'review:%';--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "Conversation_workspaceId_sourceId_review_idx";
