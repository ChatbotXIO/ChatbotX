-- Creates the dictionary of the text that conversation-source activities point
-- at, then allows the conversation-source activity pairs (inbox filters, PR 5a).
-- The enum values were added by the previous migration and cannot be used in
-- the transaction that adds them, hence this separate file.
CREATE TABLE "ContactActivityTextReference" (
	"id" bigint,
	"workspaceId" bigint,
	"referenceType" "contactActivityReferenceType" NOT NULL,
	"value" text NOT NULL,
	CONSTRAINT "ContactActivityTextReference_pkey" PRIMARY KEY("workspaceId","id"),
	CONSTRAINT "ContactActivityTextReference_referenceType_check" CHECK ("referenceType" IN ('webPage', 'webParam'))
) PARTITION BY HASH ("workspaceId");
--> statement-breakpoint
DO $$
BEGIN
  FOR i IN 0..31 LOOP
    EXECUTE format(
      'CREATE TABLE "ContactActivityTextReference_p%s" PARTITION OF "ContactActivityTextReference" FOR VALUES WITH (MODULUS 32, REMAINDER %s)',
      i,
      i
    );
  END LOOP;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX "ContactActivityTextReference_value_key" ON "ContactActivityTextReference" ("workspaceId","referenceType","value");--> statement-breakpoint
CREATE INDEX "ContactActivityTextReference_type_id_idx" ON "ContactActivityTextReference" ("workspaceId","referenceType","id");--> statement-breakpoint
CREATE INDEX "ContactActivityTextReference_value_prefix_idx" ON "ContactActivityTextReference" ("workspaceId","referenceType","value" text_pattern_ops,"id");--> statement-breakpoint
DO $$
DECLARE
  partition_count bigint;
  primary_key_columns text[];
  partition_columns text[];
  partition_index_count bigint;
  invalid_index_count bigint;
  index_name text;
  unique_key_columns text[];
BEGIN
  SELECT COUNT(*) INTO partition_count FROM pg_inherits WHERE inhparent = '"ContactActivityTextReference"'::regclass;
  IF partition_count <> 32 THEN
    RAISE EXCEPTION 'ContactActivityTextReference expected 32 partitions, got %', partition_count;
  END IF;

  SELECT array_agg(attribute.attname::text ORDER BY key_column.ordinality)
    INTO primary_key_columns
    FROM pg_constraint constraint_record
    CROSS JOIN LATERAL unnest(constraint_record.conkey) WITH ORDINALITY key_column(attnum, ordinality)
    JOIN pg_attribute attribute
      ON attribute.attrelid = constraint_record.conrelid AND attribute.attnum = key_column.attnum
   WHERE constraint_record.conrelid = '"ContactActivityTextReference"'::regclass
     AND constraint_record.contype = 'p';
  IF primary_key_columns IS DISTINCT FROM ARRAY['workspaceId', 'id']::text[] THEN
    RAISE EXCEPTION 'ContactActivityTextReference primary key mismatch: %', primary_key_columns;
  END IF;

  SELECT array_agg(attribute.attname::text)
    INTO partition_columns
    FROM pg_partitioned_table partitioned_table
    CROSS JOIN LATERAL unnest(partitioned_table.partattrs::int2[]) partition_key(attnum)
    JOIN pg_attribute attribute
      ON attribute.attrelid = partitioned_table.partrelid AND attribute.attnum = partition_key.attnum
   WHERE partitioned_table.partrelid = '"ContactActivityTextReference"'::regclass
     AND partitioned_table.partstrat = 'h';
  IF partition_columns IS DISTINCT FROM ARRAY['workspaceId']::text[] THEN
    RAISE EXCEPTION 'ContactActivityTextReference partition key mismatch: %', partition_columns;
  END IF;

  SELECT array_agg(attribute.attname::text ORDER BY key_column.ordinality)
    INTO unique_key_columns
    FROM pg_index index_record
    CROSS JOIN LATERAL unnest(index_record.indkey::int2[]) WITH ORDINALITY key_column(attnum, ordinality)
    JOIN pg_attribute attribute
      ON attribute.attrelid = index_record.indrelid AND attribute.attnum = key_column.attnum
   WHERE index_record.indexrelid = '"ContactActivityTextReference_value_key"'::regclass
     AND index_record.indisunique;
  IF unique_key_columns IS DISTINCT FROM ARRAY['workspaceId', 'referenceType', 'value']::text[] THEN
    RAISE EXCEPTION 'ContactActivityTextReference_value_key is not unique on (workspaceId, referenceType, value): %', unique_key_columns;
  END IF;

  FOREACH index_name IN ARRAY ARRAY['ContactActivityTextReference_pkey', 'ContactActivityTextReference_value_key', 'ContactActivityTextReference_type_id_idx', 'ContactActivityTextReference_value_prefix_idx'] LOOP
    SELECT COUNT(*) INTO partition_index_count FROM pg_inherits WHERE inhparent = format('%I', index_name)::regclass;
    IF partition_index_count <> 32 THEN
      RAISE EXCEPTION '% expected 32 partition indexes, got %', index_name, partition_index_count;
    END IF;
  END LOOP;

  SELECT COUNT(*) INTO invalid_index_count
    FROM pg_index index_record
   WHERE NOT index_record.indisvalid
     AND (
       index_record.indrelid = '"ContactActivityTextReference"'::regclass
       OR index_record.indrelid IN (SELECT inhrelid FROM pg_inherits WHERE inhparent = '"ContactActivityTextReference"'::regclass)
     );
  IF invalid_index_count <> 0 THEN
    RAISE EXCEPTION 'ContactActivityTextReference has % invalid indexes', invalid_index_count;
  END IF;
END $$;
--> statement-breakpoint
-- The Review table.
CREATE TYPE "reviewProvider" AS ENUM('facebook');--> statement-breakpoint
CREATE TYPE "reviewRecommendation" AS ENUM('positive', 'negative');--> statement-breakpoint
CREATE TABLE "Review" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"provider" "reviewProvider" NOT NULL,
	"providerReviewKey" text NOT NULL,
	"reviewerExternalId" text,
	"reviewerName" text,
	"recommendation" "reviewRecommendation",
	"rating" smallint,
	"text" text,
	"providerCreatedAt" timestamp(6) with time zone,
	"deletedAt" timestamp(6) with time zone,
	CONSTRAINT "Review_rating_check" CHECK ("rating" BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "Review_inboxId_providerReviewKey_key" ON "Review" ("inboxId","providerReviewKey");--> statement-breakpoint
CREATE INDEX "Review_workspaceId_createdAt_id_idx" ON "Review" ("workspaceId","createdAt" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
-- The lock timeout is set once, before the first statement that locks a hot table (the
-- foreign keys lock "Workspace" and "Inbox"), and also bounds the CHECK swap that comes last:
-- give up after 5s instead of queueing traffic behind a long transaction.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "Review" ADD CONSTRAINT "Review_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "Review" ADD CONSTRAINT "Review_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--> statement-breakpoint
-- ContactActivity is large and hash-partitioned, so the widened CHECK is added
-- NOT VALID: enforced for new rows at once, with no table scan. Dropping the old
-- CHECK in the same transaction leaves no window without one. It is never
-- validated: every existing row passes the old CHECK, which this one only
-- widens, so a scan under a lock would prove nothing (same as
-- 20261026044146_contact_activity_ad_pair_check). These two statements come
-- last so their ACCESS EXCLUSIVE lock on ContactActivity is held only until the
-- commit that follows, not while the new tables and their indexes are built
-- (the lock timeout set above applies).
ALTER TABLE "ContactActivity" DROP CONSTRAINT "ContactActivity_allowed_pair_check";--> statement-breakpoint
ALTER TABLE "ContactActivity" ADD CONSTRAINT "ContactActivity_allowed_pair_check" CHECK (("activityType" = 'flowExecuted' AND "referenceType" = 'flow' AND "parentReferenceId" = 0) OR ("activityType" = 'flowNodeExecuted' AND "referenceType" = 'flowNode' AND "parentReferenceId" <> 0) OR ("activityType" = 'automatedResponseMatched' AND "referenceType" = 'automatedResponse' AND "parentReferenceId" = 0) OR ("activityType" = 'formCompleted' AND "referenceType" = 'whatsappFlow' AND "parentReferenceId" = 0) OR ("activityType" = 'messageSent' AND "referenceType" = 'emailTopic' AND "parentReferenceId" = 0) OR ("activityType" = 'messageDelivered' AND "referenceType" = 'emailTopic' AND "parentReferenceId" = 0) OR ("activityType" = 'messageOpened' AND "referenceType" = 'emailTopic' AND "parentReferenceId" = 0) OR ("activityType" = 'messageClicked' AND "referenceType" = 'emailTopic' AND "parentReferenceId" = 0) OR ("activityType" = 'adClicked' AND "referenceType" = 'ad' AND "parentReferenceId" = 0) OR ("activityType" = 'adClicked' AND "referenceType" = 'adProvider' AND "parentReferenceId" = 0) OR ("activityType" = 'webPageVisited' AND "referenceType" = 'webPage' AND "parentReferenceId" = 0) OR ("activityType" = 'webPageVisited' AND "referenceType" = 'webParam' AND "parentReferenceId" = 0) OR ("activityType" = 'privateReplyReceived' AND "referenceType" = 'channelPost' AND "parentReferenceId" = 0) OR ("activityType" = 'originatedFrom' AND "referenceType" = 'ad' AND "parentReferenceId" = 0) OR ("activityType" = 'originatedFrom' AND "referenceType" = 'adProvider' AND "parentReferenceId" = 0) OR ("activityType" = 'originatedFrom' AND "referenceType" = 'webPage' AND "parentReferenceId" = 0) OR ("activityType" = 'originatedFrom' AND "referenceType" = 'webParam' AND "parentReferenceId" = 0)) NOT VALID;
