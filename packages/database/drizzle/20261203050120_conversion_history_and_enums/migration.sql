-- The conversion history, in one transaction: the new values of four existing enums, then
-- ConversionEvent (raw rows, a TimescaleDB hypertable), its daily rollup, the "day changed"
-- markers, the one-off backfill progress and the idempotency-key ledger (replay keys that outlive the pruned working rows). The new tables and their own new enum types do not
-- use the added enum values (PostgreSQL forbids using one before it commits), so ADD VALUE and
-- CREATE TABLE are safe together; the later migrations that do use them run after this commits.
-- ADD VALUE is forward-only: PostgreSQL cannot drop an enum value, so rolled-back app code simply
-- never writes them. All tables are new and empty, so plain CREATE INDEX is safe. No existing
-- table is altered here (the Order columns live in 050128, the Workspace columns in 050130, each
-- bounding its locks); the lock_timeout makes the brief locks the enum changes and the one foreign key
-- take on an existing table fail fast instead of queueing writers. The only existing busy table this
-- migration references is Workspace, by the ConversionEvent key, plain and added before compression is
-- enabled (a hypertable created empty in this transaction). Every other foreign key of the new tables
-- is added in the migration that locks its one busy table alone (Contact: 050125
-- conversions_contact_fks; Workspace: the Workspace migration), valid because its source table is empty. The hypertable
-- setup is hand-written (drizzle-kit cannot express it) and mirrors
-- 20260517074023_migrate_analytics_to_timescaledb_table: 30-day chunks by "occurredAt",
-- compression segmented by "workspaceId". Accepted events are at most 62 days old, so the
-- compression policy waits 70 days and inserts / retry updates never touch a compressed chunk.
-- Whole chunks are dropped after 13 months. No continuous aggregate: workspace purge cannot
-- delete from one (the rollup is the ConversionDailyStat table).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TYPE "adsConversionEventType" ADD VALUE 'orderCreated';--> statement-breakpoint
ALTER TYPE "adsConversionEventType" ADD VALUE 'orderShipped';--> statement-breakpoint
ALTER TYPE "adsConversionEventType" ADD VALUE 'orderDelivered';--> statement-breakpoint
ALTER TYPE "adsConversionEventType" ADD VALUE 'orderCanceled';--> statement-breakpoint
ALTER TYPE "adsConversionEventType" ADD VALUE 'orderReturned';--> statement-breakpoint
ALTER TYPE "importStatus" ADD VALUE 'cancelled';--> statement-breakpoint
ALTER TYPE "importType" ADD VALUE 'conversionEvents';--> statement-breakpoint
ALTER TYPE "adsConversionCapiStatus" ADD VALUE 'sending' BEFORE 'sent';--> statement-breakpoint
CREATE TYPE "conversionMatchedAs" AS ENUM('chat', 'inStore');--> statement-breakpoint
CREATE TYPE "conversionOriginStore" AS ENUM('metaCapi', 'adsConversion');--> statement-breakpoint
CREATE TYPE "conversionPlatform" AS ENUM('meta', 'google');--> statement-breakpoint
CREATE TYPE "conversionSource" AS ENUM('autoSend', 'flow', 'trigger', 'manual', 'import', 'api', 'offline', 'platformAutomatic');--> statement-breakpoint
CREATE TYPE "conversionStatPeriod" AS ENUM('day', 'month');--> statement-breakpoint
CREATE TYPE "conversionStatus" AS ENUM('queued', 'sent', 'processing', 'failed', 'skipped');--> statement-breakpoint
CREATE TABLE "ConversionDailyStat" (
	"workspaceId" bigint,
	"period" "conversionStatPeriod",
	"localDate" date,
	"destinationKey" text,
	"platform" "conversionPlatform",
	"event" text,
	"source" "conversionSource",
	"status" "conversionStatus",
	"currency" text DEFAULT '',
	"ruleId" bigint DEFAULT 0,
	"count" bigint NOT NULL,
	"valueSum" numeric DEFAULT '0' NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ConversionDailyStat_pkey" PRIMARY KEY("workspaceId","period","localDate","destinationKey","platform","event","source","status","currency","ruleId")
);--> statement-breakpoint
CREATE TABLE "ConversionEvent" (
	"id" text COLLATE "C",
	"occurredAt" timestamp(6) with time zone,
	"workspaceId" bigint NOT NULL,
	"originStore" "conversionOriginStore" NOT NULL,
	"originId" text NOT NULL,
	"platform" "conversionPlatform" NOT NULL,
	"destinationKey" text NOT NULL,
	"channel" text NOT NULL,
	"event" text NOT NULL,
	"providerEventName" text NOT NULL,
	"source" "conversionSource" NOT NULL,
	"rawSource" text NOT NULL,
	"status" "conversionStatus" NOT NULL,
	"statusReason" text,
	"value" numeric,
	"currency" text,
	"contactId" bigint,
	"contactInboxId" bigint,
	"matchedAs" "conversionMatchedAs",
	"orderId" bigint,
	"externalOrderId" text,
	"importId" bigint,
	"importRow" integer,
	"ruleId" bigint,
	"flowId" bigint,
	"createdById" bigint,
	"resendOfId" text,
	"isTest" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"adId" text,
	"referralId" bigint,
	"recordedAt" timestamp(6) with time zone NOT NULL,
	"sentAt" timestamp(6) with time zone,
	"errorCode" text,
	"products" jsonb,
	"integrationId" bigint,
	"wabaId" text,
	"sourceEventId" text,
	"originCreatedAt" timestamp(6) with time zone,
	CONSTRAINT "ConversionEvent_pkey" PRIMARY KEY("occurredAt","id")
);--> statement-breakpoint
CREATE TABLE "ConversionIdempotencyKey" (
	"workspaceId" bigint,
	"channel" text,
	"sourceKey" text,
	"originId" bigint NOT NULL,
	"requestHash" text,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ConversionIdempotencyKey_pkey" PRIMARY KEY("workspaceId","channel","sourceKey")
);--> statement-breakpoint
CREATE TABLE "ContactConversion" (
	"workspaceId" bigint NOT NULL,
	"contactId" bigint NOT NULL,
	"eventType" text NOT NULL,
	"adId" text DEFAULT '' NOT NULL,
	"channel" text NOT NULL,
	"integrationId" bigint NOT NULL,
	"occurredDate" date NOT NULL,
	CONSTRAINT "ContactConversion_pkey" PRIMARY KEY("workspaceId","contactId","eventType","adId","channel","integrationId","occurredDate")
);--> statement-breakpoint
CREATE TABLE "ConversionHistoryBackfill" (
	"store" "conversionOriginStore" PRIMARY KEY,
	"cursorId" bigint,
	"summaryCursorId" bigint,
	"summaryUpToId" bigint,
	"startedAt" timestamp(6) with time zone,
	"doneAt" timestamp(6) with time zone,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE "ConversionStatDirty" (
	"workspaceId" bigint,
	"localDate" date,
	"markedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ConversionStatDirty_pkey" PRIMARY KEY("workspaceId","localDate")
);--> statement-breakpoint
CREATE TABLE "ConversionStatClaim" (
	"workspaceId" bigint,
	"localDate" date,
	"claimedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ConversionStatClaim_pkey" PRIMARY KEY("workspaceId","localDate")
);--> statement-breakpoint
CREATE INDEX "ConversionDailyStat_period_localDate_idx" ON "ConversionDailyStat" ("period","localDate");--> statement-breakpoint
CREATE INDEX "ConversionDailyStat_workspaceId_destinationKey_status_count_idx" ON "ConversionDailyStat" ("workspaceId","destinationKey","status","count");--> statement-breakpoint
CREATE INDEX "ConversionEvent_workspaceId_occurredAt_id_idx" ON "ConversionEvent" ("workspaceId","occurredAt" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "ConversionEvent_workspaceId_destinationKey_occurredAt_idx" ON "ConversionEvent" ("workspaceId","destinationKey","occurredAt" DESC);--> statement-breakpoint
CREATE INDEX "ConversionEvent_workspaceId_destKey_status_recordedAt_idx" ON "ConversionEvent" ("workspaceId","destinationKey","status","recordedAt" DESC) WHERE "isTest" = false;--> statement-breakpoint
CREATE INDEX "ConversionEvent_workspaceId_adId_occurredAt_idx" ON "ConversionEvent" ("workspaceId","adId","occurredAt") WHERE "adId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConversionEvent_workspaceId_contactId_occurredAt_idx" ON "ConversionEvent" ("workspaceId","contactId","occurredAt" DESC) WHERE "contactId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConversionEvent_workspaceId_orderId_idx" ON "ConversionEvent" ("workspaceId","orderId") WHERE "orderId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConversionEvent_workspaceId_importId_idx" ON "ConversionEvent" ("workspaceId","importId") WHERE "importId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConversionEvent_workspaceId_ruleId_occurredAt_idx" ON "ConversionEvent" ("workspaceId","ruleId","occurredAt" DESC) WHERE "ruleId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConversionEvent_originStore_originId_occurredAt_idx" ON "ConversionEvent" ("originStore","originId","occurredAt");--> statement-breakpoint
CREATE INDEX "ConversionStatDirty_markedAt_idx" ON "ConversionStatDirty" ("markedAt");--> statement-breakpoint
CREATE INDEX "ContactConversion_contactId_idx" ON "ContactConversion" ("contactId");--> statement-breakpoint
CREATE INDEX "ConversionStatClaim_claimedAt_idx" ON "ConversionStatClaim" ("claimedAt");--> statement-breakpoint
CREATE INDEX "ConversionIdempotencyKey_createdAt_idx" ON "ConversionIdempotencyKey" ("createdAt");--> statement-breakpoint
ALTER TABLE "ConversionEvent" ADD CONSTRAINT "ConversionEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE;--> statement-breakpoint
SELECT create_hypertable(
  '"ConversionEvent"',
  by_range('occurredAt', INTERVAL '30 days'),
  if_not_exists => TRUE
);--> statement-breakpoint
ALTER TABLE "ConversionEvent" SET (
  timescaledb.compress = TRUE,
  timescaledb.compress_segmentby = '"workspaceId"',
  timescaledb.compress_orderby = '"occurredAt" DESC, "id" DESC'
);--> statement-breakpoint
SELECT add_compression_policy('"ConversionEvent"', INTERVAL '70 days', if_not_exists => TRUE);--> statement-breakpoint
SELECT add_retention_policy('"ConversionEvent"', INTERVAL '13 months', if_not_exists => TRUE);
