-- Contact keyword search also matches "displayName": the index is rebuilt under
-- a new name with that column, and the old one is dropped only once the new one
-- is valid. The old index keeps serving until then.
-- This migration holds CONCURRENTLY statements, so the runner executes it
-- outside a transaction, one statement at a time; it stays unrecorded when one
-- fails, and every statement is re-runnable (a failed run can simply be rerun).
--
-- DEPLOY: an old release's keyword search (first name OR last name, same
-- expressions) is answered by the new index too (a BitmapOr over it), so it
-- keeps using an index once the old one is dropped.
--
-- A failed CONCURRENTLY build leaves an INVALID index that IF NOT EXISTS would
-- skip. Drop such a leftover (only an invalid one: a valid index from an earlier
-- run is kept, so a rerun does not rebuild it). A DO block cannot run
-- DROP INDEX CONCURRENTLY, so this is a plain DROP INDEX.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'Contact_name_phone_trgm_idx'
      AND NOT i.indisvalid
  ) THEN
    DROP INDEX public."Contact_name_phone_trgm_idx";
  END IF;
END
$$;--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Contact_name_phone_trgm_idx" ON "Contact" USING gin (contact_search_fold("firstName") gin_trgm_ops,contact_search_fold("lastName") gin_trgm_ops,contact_search_fold("displayName") gin_trgm_ops,regexp_replace("phoneNumber", '[^0-9]', '', 'g') gin_trgm_ops);--> statement-breakpoint
-- Stops here, before the old index goes, unless the new one is usable.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'Contact_name_phone_trgm_idx'
      AND i.indisvalid
      AND i.indisready
  ) THEN
    RAISE EXCEPTION 'Contact_name_phone_trgm_idx is missing or invalid; keeping Contact_search_trgm_idx. Rerun the migration.';
  END IF;
END
$$;--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "Contact_search_trgm_idx";
