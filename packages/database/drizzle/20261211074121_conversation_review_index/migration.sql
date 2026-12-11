-- Review conversations all carry `sourceId = 'review:<Review.id>'`. Listing them (`kind=review`, alone or with a
-- reply state, an order or a `recommendation`) on the existing indexes reads every conversation of the workspace
-- (measured with the rendered list SQL on 300k conversations, 5,000 of them review threads: 4,345-4,892 buffers
-- per page); this partial index makes the cost proportional to the workspace's review conversations instead
-- (`kind=review` 408 buffers, with a `recommendation` 49-621). It does not carry the list order: a reply-state
-- list still visits every matching review thread of the workspace before sorting (2,500 unreplied threads:
-- 10,112 buffers, 2.3 ms against 14 ms without the index). The query predicate is
-- `"sourceId" IS NOT NULL AND "sourceId" LIKE 'review:%'`, whose LIKE conjunct is this index's predicate.
-- CONCURRENTLY cannot run in a transaction, so the migration runs unwrapped (same precedent as
-- 20261125025425_posts_concurrent_indexes). It is not atomic, so each statement is re-runnable: a build that
-- failed midway leaves an INVALID index that IF NOT EXISTS would skip, so the guard drops it first.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"Conversation_workspaceId_sourceId_review_idx"') AND NOT indisvalid) THEN
    DROP INDEX "Conversation_workspaceId_sourceId_review_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Conversation_workspaceId_sourceId_review_idx" ON "Conversation" ("workspaceId","sourceId") WHERE "sourceId" LIKE 'review:%';
