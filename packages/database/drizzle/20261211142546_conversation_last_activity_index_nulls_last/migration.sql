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
-- 20261211140855_conversation_review_order_indexes). It is not atomic, so each statement is re-runnable: a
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
