CREATE TYPE "adsPhoneCountMode" AS ENUM('perAdClick', 'perContact', 'perMessage');--> statement-breakpoint
CREATE TYPE "adsAttributionState" AS ENUM('attributed', 'organic', 'retracted');--> statement-breakpoint
CREATE TYPE "adsOrderAcceptedAtSource" AS ENUM('orderEvent', 'store');--> statement-breakpoint
CREATE TYPE "adsOutcomeType" AS ENUM('conversationStarted', 'phoneCaptured', 'orderCreated');--> statement-breakpoint
CREATE TABLE "AdsSettings" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"phoneCountMode" "adsPhoneCountMode" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "AdvertisingAttributionFact" (
	"workspaceId" bigint,
	"outcomeType" "adsOutcomeType",
	"outcomeKey" text,
	"attributionVersion" text,
	"outcomeOccurredAt" timestamp(6) with time zone NOT NULL,
	"contactId" bigint NOT NULL,
	"contactInboxId" bigint,
	"inboxId" bigint,
	"channel" text,
	"state" "adsAttributionState" NOT NULL,
	"network" text,
	"adKey" text,
	"campaignId" text,
	"referralEventId" bigint,
	"touchAt" timestamp(6) with time zone,
	"orderStatus" "orderStatus",
	"paymentStatus" "paymentStatus",
	"orderAcceptedAt" timestamp(6) with time zone,
	"orderAcceptedAtSource" "adsOrderAcceptedAtSource",
	"value" numeric(23,6),
	"currency" text,
	"revision" bigint NOT NULL,
	"computedAt" timestamp(6) with time zone NOT NULL,
	CONSTRAINT "AdvertisingAttributionFact_pkey" PRIMARY KEY("workspaceId","outcomeType","outcomeKey","attributionVersion")
) PARTITION BY HASH ("workspaceId");
--> statement-breakpoint
DO $$
BEGIN
  FOR i IN 0..31 LOOP
    EXECUTE format(
      'CREATE TABLE "AdvertisingAttributionFact_p%s" PARTITION OF "AdvertisingAttributionFact" FOR VALUES WITH (MODULUS 32, REMAINDER %s)',
      i,
      i
    );
  END LOOP;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX "AdsSettings_workspaceId_key" ON "AdsSettings" ("workspaceId");--> statement-breakpoint
CREATE INDEX "AdvertisingAttributionFact_outcome_idx" ON "AdvertisingAttributionFact" ("workspaceId","outcomeType","outcomeOccurredAt") INCLUDE ("attributionVersion","state","network","contactId","referralEventId");--> statement-breakpoint
CREATE INDEX "AdvertisingAttributionFact_contact_idx" ON "AdvertisingAttributionFact" ("workspaceId","contactId");--> statement-breakpoint
ALTER TABLE "AdsSettings" ADD CONSTRAINT "AdsSettings_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--> statement-breakpoint
DO $$
DECLARE
  partition_count bigint;
  primary_key_columns text[];
  partition_columns text[];
  partition_index_count bigint;
  index_name text;
BEGIN
  SELECT COUNT(*) INTO partition_count FROM pg_inherits WHERE inhparent = '"AdvertisingAttributionFact"'::regclass;
  IF partition_count <> 32 THEN
    RAISE EXCEPTION 'AdvertisingAttributionFact expected 32 partitions, got %', partition_count;
  END IF;

  SELECT array_agg(attribute.attname::text ORDER BY key_column.ordinality)
    INTO primary_key_columns
    FROM pg_constraint constraint_record
    CROSS JOIN LATERAL unnest(constraint_record.conkey) WITH ORDINALITY key_column(attnum, ordinality)
    JOIN pg_attribute attribute
      ON attribute.attrelid = constraint_record.conrelid AND attribute.attnum = key_column.attnum
   WHERE constraint_record.conrelid = '"AdvertisingAttributionFact"'::regclass
     AND constraint_record.contype = 'p';
  IF primary_key_columns IS DISTINCT FROM ARRAY['workspaceId', 'outcomeType', 'outcomeKey', 'attributionVersion']::text[] THEN
    RAISE EXCEPTION 'AdvertisingAttributionFact primary key mismatch: %', primary_key_columns;
  END IF;

  SELECT array_agg(attribute.attname::text)
    INTO partition_columns
    FROM pg_partitioned_table partitioned_table
    CROSS JOIN LATERAL unnest(partitioned_table.partattrs::int2[]) partition_key(attnum)
    JOIN pg_attribute attribute
      ON attribute.attrelid = partitioned_table.partrelid AND attribute.attnum = partition_key.attnum
   WHERE partitioned_table.partrelid = '"AdvertisingAttributionFact"'::regclass
     AND partitioned_table.partstrat = 'h';
  IF partition_columns IS DISTINCT FROM ARRAY['workspaceId']::text[] THEN
    RAISE EXCEPTION 'AdvertisingAttributionFact partition key mismatch: %', partition_columns;
  END IF;

  FOREACH index_name IN ARRAY ARRAY['AdvertisingAttributionFact_outcome_idx', 'AdvertisingAttributionFact_contact_idx'] LOOP
    SELECT COUNT(*) INTO partition_index_count FROM pg_inherits WHERE inhparent = format('%I', index_name)::regclass;
    IF partition_index_count <> 32 THEN
      RAISE EXCEPTION '% expected 32 partition indexes, got %', index_name, partition_index_count;
    END IF;
  END LOOP;
END $$;
