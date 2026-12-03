-- The reply-watch reads touch only the contact inboxes with a watch outcome, so both indexes are partial and
-- hold none of the rest of a huge ContactInbox table. Its own migration because CONCURRENTLY cannot run in a transaction
-- (same precedent as 20261019070504_conversation_response_due_index); the runner executes the statements of a migration
-- that has a CONCURRENTLY one one by one, outside a transaction.
-- If this fails midway it leaves an INVALID index that IF NOT EXISTS would skip on a rerun:
-- check pg_index.indisvalid and DROP INDEX CONCURRENTLY the invalid one first.
-- 1. Per-inbox reads (setup summary, listings).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContactInbox_inboxId_aiReplyWatchOutcome_idx" ON "ContactInbox" ("inboxId","aiReplyWatchOutcome") WHERE "aiReplyWatchOutcome" IS NOT NULL;--> statement-breakpoint
-- 2. The sweeps across every inbox: stale `pending` watches and the 7 day `autoTaken` retention.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContactInbox_aiReplyWatchOutcome_since_id_idx" ON "ContactInbox" ("aiReplyWatchOutcome","aiReplyWatchSince","id") WHERE "aiReplyWatchOutcome" IS NOT NULL;
