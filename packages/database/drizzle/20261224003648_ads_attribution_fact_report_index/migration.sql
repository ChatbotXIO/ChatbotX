-- Two indexes, both built CONCURRENTLY (CONCURRENTLY cannot run in a transaction or a DO block, so the
-- runner applies this file unwrapped and every statement is re-runnable). Definitions are checked (IF NOT
-- EXISTS only checks the name); a build that failed midway leaves an INVALID index that IF NOT EXISTS would
-- skip, so an invalid unattached one is dropped first under a NOWAIT lock (a busy table fails fast instead
-- of queueing behind readers and blocking writes; re-run the migration). drizzle cannot declare INCLUDE.
--
-- 1. ContactReferralEvent_clicked_ad_idx, for the clicked-ad contact filter: the contacts with an ad click of
--    one ad of one network in a time range, optionally on one channel or some inboxes. The key expression is
--    `contactReferralEventAdKeySql` (the ad id, or adGroupId~adId for Google), used verbatim by the query.
-- 2. AdvertisingAttributionFact_report_idx, covering index for the ads reports (Attributed ads, Time report):
--    the keys of AdvertisingAttributionFact_outcome_idx (kept) plus every column the reports read, so a
--    whole-range report is an index-only scan. The table is HASH-partitioned (32 partitions) and
--    CONCURRENTLY is refused on a partitioned table, so: an invalid ON ONLY parent index, then per partition
--    CREATE INDEX CONCURRENTLY + ATTACH PARTITION; the parent becomes valid once all 32 are attached. The
--    leaf preflight is one loop, but each CONCURRENTLY build must be its own top-level statement and each
--    attach keeps its own transaction (its ACCESS EXCLUSIVE leaf lock is released before the next build),
--    so those cannot be a loop. The last statement fails unless the parent is valid with 32 partitions.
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
--> statement-breakpoint
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_report_idx"') IS NULL THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN SHARE MODE NOWAIT;
    CREATE INDEX "AdvertisingAttributionFact_report_idx" ON ONLY public."AdvertisingAttributionFact" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
  END IF;

  IF to_regclass('public."AdvertisingAttributionFact_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_report_idx ON ONLY public.AdvertisingAttributionFact USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_report_idx';
    END IF;
  END IF;

END
$migration$;
--> statement-breakpoint
DO $migration$
DECLARE
  p integer;
  table_name text;
  index_name text;
  index_oid regclass;
  definition_tail CONSTANT text :=
    ' USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)';
BEGIN

  FOR p IN 0..31 LOOP
    table_name := format('AdvertisingAttributionFact_p%s', p);
    index_name := table_name || '_report_idx';
    index_oid := to_regclass(format('public.%I', index_name));
    CONTINUE WHEN index_oid IS NULL;

    IF replace(pg_get_indexdef(index_oid), '"', '')
       IS DISTINCT FROM format('CREATE INDEX %s ON public.%s%s', index_name, table_name, definition_tail) THEN
      RAISE EXCEPTION 'Unexpected index definition: %', index_name;
    END IF;
    IF EXISTS (SELECT FROM pg_index WHERE indexrelid = index_oid AND NOT indisvalid) THEN
      IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = index_oid) THEN
        RAISE EXCEPTION 'Invalid attached index requires investigation: %', index_name;
      END IF;
      EXECUTE format('LOCK TABLE ONLY public.%I IN ACCESS EXCLUSIVE MODE NOWAIT', table_name);
      EXECUTE format('DROP INDEX public.%I', index_name);
    END IF;
  END LOOP;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p0_report_idx" ON public."AdvertisingAttributionFact_p0" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p0_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p0_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p0_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p0" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p0_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p1_report_idx" ON public."AdvertisingAttributionFact_p1" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p1_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p1_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p1_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p1" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p1_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p2_report_idx" ON public."AdvertisingAttributionFact_p2" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p2_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p2_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p2_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p2" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p2_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p3_report_idx" ON public."AdvertisingAttributionFact_p3" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p3_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p3_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p3_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p3" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p3_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p4_report_idx" ON public."AdvertisingAttributionFact_p4" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p4_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p4_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p4_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p4" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p4_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p5_report_idx" ON public."AdvertisingAttributionFact_p5" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p5_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p5_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p5_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p5" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p5_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p6_report_idx" ON public."AdvertisingAttributionFact_p6" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p6_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p6_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p6_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p6" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p6_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p7_report_idx" ON public."AdvertisingAttributionFact_p7" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p7_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p7_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p7_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p7" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p7_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p8_report_idx" ON public."AdvertisingAttributionFact_p8" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p8_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p8_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p8_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p8" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p8_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p9_report_idx" ON public."AdvertisingAttributionFact_p9" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p9_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p9_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p9_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p9" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p9_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p10_report_idx" ON public."AdvertisingAttributionFact_p10" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p10_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p10_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p10_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p10" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p10_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p11_report_idx" ON public."AdvertisingAttributionFact_p11" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p11_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p11_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p11_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p11" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p11_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p12_report_idx" ON public."AdvertisingAttributionFact_p12" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p12_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p12_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p12_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p12" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p12_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p13_report_idx" ON public."AdvertisingAttributionFact_p13" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p13_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p13_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p13_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p13" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p13_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p14_report_idx" ON public."AdvertisingAttributionFact_p14" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p14_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p14_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p14_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p14" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p14_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p15_report_idx" ON public."AdvertisingAttributionFact_p15" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p15_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p15_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p15_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p15" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p15_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p16_report_idx" ON public."AdvertisingAttributionFact_p16" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p16_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p16_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p16_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p16" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p16_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p17_report_idx" ON public."AdvertisingAttributionFact_p17" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p17_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p17_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p17_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p17" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p17_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p18_report_idx" ON public."AdvertisingAttributionFact_p18" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p18_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p18_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p18_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p18" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p18_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p19_report_idx" ON public."AdvertisingAttributionFact_p19" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p19_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p19_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p19_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p19" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p19_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p20_report_idx" ON public."AdvertisingAttributionFact_p20" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p20_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p20_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p20_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p20" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p20_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p21_report_idx" ON public."AdvertisingAttributionFact_p21" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p21_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p21_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p21_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p21" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p21_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p22_report_idx" ON public."AdvertisingAttributionFact_p22" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p22_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p22_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p22_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p22" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p22_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p23_report_idx" ON public."AdvertisingAttributionFact_p23" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p23_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p23_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p23_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p23" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p23_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p24_report_idx" ON public."AdvertisingAttributionFact_p24" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p24_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p24_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p24_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p24" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p24_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p25_report_idx" ON public."AdvertisingAttributionFact_p25" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p25_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p25_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p25_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p25" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p25_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p26_report_idx" ON public."AdvertisingAttributionFact_p26" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p26_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p26_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p26_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p26" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p26_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p27_report_idx" ON public."AdvertisingAttributionFact_p27" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p27_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p27_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p27_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p27" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p27_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p28_report_idx" ON public."AdvertisingAttributionFact_p28" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p28_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p28_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p28_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p28" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p28_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p29_report_idx" ON public."AdvertisingAttributionFact_p29" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p29_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p29_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p29_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p29" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p29_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p30_report_idx" ON public."AdvertisingAttributionFact_p30" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p30_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p30_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p30_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p30" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p30_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AdvertisingAttributionFact_p31_report_idx" ON public."AdvertisingAttributionFact_p31" USING btree ("workspaceId", "outcomeType", "outcomeOccurredAt") INCLUDE ("attributionVersion", "state", "network", "adKey", "campaignId", "contactId", "referralEventId", "channel", "inboxId", "touchAt", "orderStatus", "paymentStatus", "orderAcceptedAt", "orderAcceptedAtSource", "value", "currency");
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p31_report_idx"') AND indisvalid AND indisready
  ) THEN
    RAISE EXCEPTION 'Leaf index is not ready: AdvertisingAttributionFact_p31_report_idx';
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_inherits
    WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p31_report_idx"')
      AND inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) THEN
    LOCK TABLE ONLY public."AdvertisingAttributionFact" IN ACCESS SHARE MODE NOWAIT;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p31" IN ACCESS EXCLUSIVE MODE NOWAIT;
    ALTER INDEX public."AdvertisingAttributionFact_report_idx" ATTACH PARTITION public."AdvertisingAttributionFact_p31_report_idx";
  END IF;

END
$migration$;
--> statement-breakpoint
DO $migration$
BEGIN

  IF NOT EXISTS (
    SELECT FROM pg_index
    WHERE indexrelid = 'public."AdvertisingAttributionFact_report_idx"'::regclass AND indisvalid
  ) OR (
    SELECT count(*) FROM pg_inherits
    WHERE inhparent = 'public."AdvertisingAttributionFact_report_idx"'::regclass
  ) <> 32 THEN
    RAISE EXCEPTION 'Report index incomplete';
  END IF;

END
$migration$;
