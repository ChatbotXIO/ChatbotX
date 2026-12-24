-- Index for the clicked-ad contact filter: the contacts with an ad click of one ad of one network in a time
-- range, optionally on one channel or some inboxes. The key expression is `contactReferralEventAdKeySql`
-- (the ad key of the ad reports: the ad id, or adGroupId~adId for Google) and the query uses it verbatim.
-- CREATE INDEX CONCURRENTLY cannot run in a transaction (or a DO block), so the runner applies this file
-- unwrapped: every statement is re-runnable. The definition is checked (IF NOT EXISTS only checks the
-- name). A build that failed midway leaves an INVALID index that IF NOT EXISTS would skip, so it is
-- dropped first under a NOWAIT lock (a busy table fails fast instead of queueing behind readers and
-- blocking writes; re-run the migration); a valid one is kept. The last statement fails unless the index
-- is valid. INCLUDE is added here because drizzle cannot declare it.
DO $migration$
DECLARE
  expected CONSTANT text := $def$CREATE INDEX ContactReferralEvent_clicked_ad_idx ON public.ContactReferralEvent USING btree (workspaceId, provider, ( CASE WHEN (provider = 'google'::text) THEN ((NULLIF(adGroupId, ''::text) || '~'::text) || NULLIF(adId, ''::text)) ELSE NULLIF(adId, ''::text) END), occurredAt, contactId) INCLUDE (channel, contactInboxId) WHERE (type = 'ad'::text)$def$;
BEGIN

  IF to_regclass('public."ContactReferralEvent_clicked_ad_idx"') IS NOT NULL THEN
    IF regexp_replace(replace(pg_get_indexdef(to_regclass('public."ContactReferralEvent_clicked_ad_idx"')), '"', ''), '\s+', ' ', 'g')
       IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'Unexpected index definition: ContactReferralEvent_clicked_ad_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."ContactReferralEvent_clicked_ad_idx"') AND NOT indisvalid
  ) THEN
    LOCK TABLE ONLY public."ContactReferralEvent" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."ContactReferralEvent_clicked_ad_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContactReferralEvent_clicked_ad_idx" ON public."ContactReferralEvent" ("workspaceId","provider",(CASE WHEN "provider" = 'google' THEN NULLIF("adGroupId", '') || '~' || NULLIF("adId", '') ELSE NULLIF("adId", '') END),"occurredAt","contactId") INCLUDE ("channel","contactInboxId") WHERE "type" = 'ad';
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."ContactReferralEvent_clicked_ad_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Index is not valid: ContactReferralEvent_clicked_ad_idx';
  END IF;

END
$migration$;
