-- Covering index for the ads reports (Attributed ads, Time report): same keys as
-- AdvertisingAttributionFact_outcome_idx (kept) plus every column the report queries read, so a
-- whole-range report is an index-only scan instead of a PK + heap scan. drizzle cannot declare INCLUDE.
-- The table is HASH-partitioned (32 partitions) and CONCURRENTLY is refused on a partitioned table, so:
-- an invalid ON ONLY parent index, then per partition CREATE INDEX CONCURRENTLY + ATTACH PARTITION; the
-- parent becomes valid once all 32 are attached. CONCURRENTLY cannot run in a transaction (or a DO
-- block), so the runner applies this file unwrapped: every statement is re-runnable. Definitions are
-- checked (IF NOT EXISTS only checks the name), an INVALID unattached leaf left by a failed build is
-- dropped, metadata locks use NOWAIT (a busy table fails fast; re-run the migration), and the last
-- statement fails unless the parent is valid with 32 attached partitions.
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
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p0_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p0_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p0_report_idx ON public.AdvertisingAttributionFact_p0 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p0_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p0_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p0_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p0_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p0" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p0_report_idx";
  END IF;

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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p1_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p1_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p1_report_idx ON public.AdvertisingAttributionFact_p1 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p1_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p1_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p1_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p1_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p1" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p1_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p2_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p2_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p2_report_idx ON public.AdvertisingAttributionFact_p2 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p2_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p2_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p2_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p2_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p2" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p2_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p3_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p3_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p3_report_idx ON public.AdvertisingAttributionFact_p3 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p3_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p3_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p3_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p3_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p3" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p3_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p4_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p4_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p4_report_idx ON public.AdvertisingAttributionFact_p4 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p4_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p4_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p4_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p4_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p4" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p4_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p5_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p5_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p5_report_idx ON public.AdvertisingAttributionFact_p5 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p5_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p5_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p5_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p5_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p5" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p5_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p6_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p6_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p6_report_idx ON public.AdvertisingAttributionFact_p6 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p6_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p6_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p6_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p6_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p6" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p6_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p7_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p7_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p7_report_idx ON public.AdvertisingAttributionFact_p7 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p7_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p7_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p7_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p7_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p7" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p7_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p8_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p8_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p8_report_idx ON public.AdvertisingAttributionFact_p8 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p8_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p8_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p8_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p8_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p8" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p8_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p9_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p9_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p9_report_idx ON public.AdvertisingAttributionFact_p9 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p9_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p9_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p9_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p9_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p9" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p9_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p10_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p10_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p10_report_idx ON public.AdvertisingAttributionFact_p10 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p10_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p10_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p10_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p10_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p10" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p10_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p11_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p11_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p11_report_idx ON public.AdvertisingAttributionFact_p11 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p11_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p11_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p11_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p11_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p11" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p11_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p12_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p12_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p12_report_idx ON public.AdvertisingAttributionFact_p12 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p12_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p12_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p12_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p12_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p12" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p12_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p13_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p13_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p13_report_idx ON public.AdvertisingAttributionFact_p13 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p13_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p13_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p13_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p13_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p13" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p13_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p14_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p14_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p14_report_idx ON public.AdvertisingAttributionFact_p14 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p14_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p14_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p14_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p14_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p14" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p14_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p15_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p15_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p15_report_idx ON public.AdvertisingAttributionFact_p15 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p15_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p15_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p15_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p15_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p15" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p15_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p16_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p16_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p16_report_idx ON public.AdvertisingAttributionFact_p16 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p16_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p16_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p16_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p16_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p16" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p16_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p17_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p17_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p17_report_idx ON public.AdvertisingAttributionFact_p17 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p17_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p17_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p17_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p17_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p17" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p17_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p18_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p18_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p18_report_idx ON public.AdvertisingAttributionFact_p18 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p18_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p18_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p18_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p18_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p18" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p18_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p19_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p19_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p19_report_idx ON public.AdvertisingAttributionFact_p19 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p19_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p19_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p19_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p19_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p19" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p19_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p20_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p20_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p20_report_idx ON public.AdvertisingAttributionFact_p20 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p20_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p20_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p20_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p20_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p20" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p20_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p21_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p21_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p21_report_idx ON public.AdvertisingAttributionFact_p21 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p21_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p21_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p21_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p21_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p21" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p21_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p22_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p22_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p22_report_idx ON public.AdvertisingAttributionFact_p22 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p22_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p22_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p22_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p22_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p22" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p22_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p23_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p23_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p23_report_idx ON public.AdvertisingAttributionFact_p23 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p23_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p23_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p23_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p23_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p23" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p23_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p24_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p24_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p24_report_idx ON public.AdvertisingAttributionFact_p24 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p24_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p24_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p24_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p24_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p24" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p24_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p25_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p25_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p25_report_idx ON public.AdvertisingAttributionFact_p25 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p25_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p25_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p25_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p25_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p25" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p25_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p26_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p26_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p26_report_idx ON public.AdvertisingAttributionFact_p26 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p26_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p26_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p26_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p26_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p26" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p26_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p27_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p27_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p27_report_idx ON public.AdvertisingAttributionFact_p27 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p27_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p27_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p27_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p27_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p27" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p27_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p28_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p28_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p28_report_idx ON public.AdvertisingAttributionFact_p28 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p28_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p28_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p28_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p28_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p28" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p28_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p29_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p29_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p29_report_idx ON public.AdvertisingAttributionFact_p29 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p29_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p29_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p29_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p29_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p29" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p29_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p30_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p30_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p30_report_idx ON public.AdvertisingAttributionFact_p30 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p30_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p30_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p30_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p30_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p30" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p30_report_idx";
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
DO $migration$
BEGIN

  IF to_regclass('public."AdvertisingAttributionFact_p31_report_idx"') IS NOT NULL THEN
    IF replace(pg_get_indexdef(to_regclass('public."AdvertisingAttributionFact_p31_report_idx"')), '"', '')
       IS DISTINCT FROM 'CREATE INDEX AdvertisingAttributionFact_p31_report_idx ON public.AdvertisingAttributionFact_p31 USING btree (workspaceId, outcomeType, outcomeOccurredAt) INCLUDE (attributionVersion, state, network, adKey, campaignId, contactId, referralEventId, channel, inboxId, touchAt, orderStatus, paymentStatus, orderAcceptedAt, orderAcceptedAtSource, value, currency)' THEN
      RAISE EXCEPTION 'Unexpected index definition: AdvertisingAttributionFact_p31_report_idx';
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM pg_index WHERE indexrelid = to_regclass('public."AdvertisingAttributionFact_p31_report_idx"') AND NOT indisvalid
  ) THEN
    IF EXISTS (SELECT FROM pg_inherits WHERE inhrelid = to_regclass('public."AdvertisingAttributionFact_p31_report_idx"')) THEN
      RAISE EXCEPTION 'Invalid attached index requires investigation: AdvertisingAttributionFact_p31_report_idx';
    END IF;
    LOCK TABLE ONLY public."AdvertisingAttributionFact_p31" IN ACCESS EXCLUSIVE MODE NOWAIT;
    DROP INDEX public."AdvertisingAttributionFact_p31_report_idx";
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
--> statement-breakpoint
