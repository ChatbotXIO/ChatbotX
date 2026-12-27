-- Personal reports filter the immutable tenant/payer before paging by time.
-- Build concurrently so charge admission and settlement can continue writing.
-- The runner executes this migration outside a transaction. Recover an invalid
-- index left by an interrupted build; a valid index is kept on a rerun.
DO $$
BEGIN
  SET LOCAL lock_timeout = '5s';
  IF EXISTS (SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('"PlatformAiCharge_owner_page_idx"') AND NOT indisvalid) THEN
    DROP INDEX "PlatformAiCharge_owner_page_idx";
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "PlatformAiCharge_owner_page_idx" ON "PlatformAiCharge" ("tenantId","ownerId","createdAt","callId");
