-- Range-lookup indexes of the inbox date filters ("created" on the customer's first message, "updated" on a state or
-- tag change). None of them carries the inbox list order (lastActivityAt DESC, id DESC), so the planner cannot walk one
-- under LIMIT and filter the rest. Every indexed column is still NULL on every existing row; the writers ship later.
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
