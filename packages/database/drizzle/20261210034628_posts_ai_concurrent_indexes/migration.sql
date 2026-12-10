-- Posts AI indexes on the hot SocialPost and MediaLibraryFile tables, split out of
-- the add_posts_ai migration so they are built CONCURRENTLY (no write lock while they
-- build). CONCURRENTLY cannot run in a transaction, so this migration runs unwrapped
-- (precedent: 20261125025425_posts_concurrent_indexes). It is not atomic, so each
-- statement is re-runnable: a build that failed midway leaves an INVALID index that
-- IF NOT EXISTS would skip, so the guard before each build drops it first.
-- SocialPost_approvalPending_idx / _approvalExpired_idx: the "awaiting approval" lists.
-- SocialPost_approvalOverdue_idx: the expiry sweep across every workspace.
-- SocialPost_aiStudioGuided_idx: the guided flow's "In progress" drafts.
-- MediaLibraryFile_processing_idx: the hourly sweep of files stuck in `processing`.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"MediaLibraryFile_processing_idx"') AND NOT indisvalid) THEN
    DROP INDEX "MediaLibraryFile_processing_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "MediaLibraryFile_processing_idx" ON "MediaLibraryFile" ("updatedAt","id") WHERE "status" = 'processing';
--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"SocialPost_approvalPending_idx"') AND NOT indisvalid) THEN
    DROP INDEX "SocialPost_approvalPending_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SocialPost_approvalPending_idx" ON "SocialPost" ("workspaceId","approvalSlotAt","id") WHERE "approvalState" = 'pending';
--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"SocialPost_approvalOverdue_idx"') AND NOT indisvalid) THEN
    DROP INDEX "SocialPost_approvalOverdue_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SocialPost_approvalOverdue_idx" ON "SocialPost" ("approvalSlotAt","id") WHERE "approvalState" = 'pending';
--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"SocialPost_approvalExpired_idx"') AND NOT indisvalid) THEN
    DROP INDEX "SocialPost_approvalExpired_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SocialPost_approvalExpired_idx" ON "SocialPost" ("workspaceId","approvalSlotAt","id") WHERE "approvalState" = 'expired';
--> statement-breakpoint
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"SocialPost_aiStudioGuided_idx"') AND NOT indisvalid) THEN
    DROP INDEX "SocialPost_aiStudioGuided_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SocialPost_aiStudioGuided_idx" ON "SocialPost" ("workspaceId","createdAt","id") WHERE ("aiStudio" -> 'guided') IS NOT NULL;
