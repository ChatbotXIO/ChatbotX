-- Contact keyword search: accent-insensitive names, phones compared by digits.
-- This migration holds CONCURRENTLY statements, so the runner executes it
-- outside a transaction and every statement is individually re-runnable.
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;--> statement-breakpoint
-- `unaccent` is only STABLE, so it cannot be indexed directly. The wrapper pins
-- the dictionary (schema-qualified), which is what makes IMMUTABLE true. If the
-- fold ever changes, rebuild "Contact_search_trgm_idx" in the same migration.
CREATE OR REPLACE FUNCTION public.contact_search_fold(text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, $1)) $$;--> statement-breakpoint
-- An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS
-- would skip, recording the migration with no usable index. This migration only
-- runs while unrecorded, so an index found here is the leftover of a failed run.
DROP INDEX CONCURRENTLY IF EXISTS "Contact_search_trgm_idx";--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Contact_search_trgm_idx" ON "Contact" USING gin (contact_search_fold("firstName") gin_trgm_ops,contact_search_fold("lastName") gin_trgm_ops,regexp_replace("phoneNumber", '[^0-9]', '', 'g') gin_trgm_ops);--> statement-breakpoint
-- The raw trigram indexes on "firstName" and "lastName" have no reader left: keyword search, the pipeline
-- board and the appointments search match the folded expressions of "Contact_search_trgm_idx"
-- (created above), and saved name filters match the generated "fullName", which these
-- two indexes never covered. Dropping them removes two GIN maintenances from every contact insert and name
-- update (measured on 102k rows: 50k inserts 417 ms -> 298 ms). "Contact_phoneNumber_trgm_idx" and
-- "Contact_email_trgm_idx" stay: saved phone / email filters still match the raw columns.
-- DEPLOY: The previous release's Contacts and Inbox keyword could
-- not use these indexes anyway (their OR held a correlated EXISTS), nor could its appointments search (it ORs
-- the unindexed "fullName"); only its contact EXPORT keyword (a plain OR of ILIKEs) loses an index, and only
-- on workers still running the old code during the rollout.
-- Rollback = recreate concurrently and check pg_index.indisvalid:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "Contact_firstName_trgm_idx" ON "Contact" USING gin ("firstName" gin_trgm_ops);
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "Contact_lastName_trgm_idx" ON "Contact" USING gin ("lastName" gin_trgm_ops);
DROP INDEX CONCURRENTLY IF EXISTS "Contact_firstName_trgm_idx";--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS "Contact_lastName_trgm_idx";
