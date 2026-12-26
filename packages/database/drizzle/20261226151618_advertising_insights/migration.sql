CREATE TYPE "advertisingInsightGrain" AS ENUM('daily', 'hourly');--> statement-breakpoint
CREATE TYPE "advertisingInsightLevel" AS ENUM('ad', 'adSet');--> statement-breakpoint
CREATE TABLE "AdvertisingInsightCoverage" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"advertisingAccountId" bigint NOT NULL,
	"grain" "advertisingInsightGrain" NOT NULL,
	"entityLevel" "advertisingInsightLevel" NOT NULL,
	"metricSetVersion" smallint NOT NULL,
	"accountTimezone" text NOT NULL,
	"coveredFromAt" timestamp(6) with time zone NOT NULL,
	"coveredToAt" timestamp(6) with time zone NOT NULL,
	"dataAsOf" timestamp(6) with time zone NOT NULL,
	"lastCorrectionAt" timestamp(6) with time zone,
	"correctionCursorAt" timestamp(6) with time zone,
	"correctionStartedAt" timestamp(6) with time zone,
	"lastChunkRowCount" integer
);
--> statement-breakpoint
CREATE TABLE "AdvertisingInsightDaily" (
	"workspaceId" bigint,
	"network" "advertisingNetwork" NOT NULL,
	"advertisingAccountId" bigint,
	"entityLevel" "advertisingInsightLevel",
	"entityKey" text,
	"bucketStart" timestamp(6) with time zone,
	"providerLocalDate" date NOT NULL,
	"accountTimezone" text NOT NULL,
	"currency" text NOT NULL,
	"metricSetVersion" smallint NOT NULL,
	"dataAsOf" timestamp(6) with time zone NOT NULL,
	"syncedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"spend" numeric(38,9),
	"impressions" bigint,
	"clicksAll" bigint,
	"linkClicks" bigint,
	"messagingConversationsStarted" numeric(38,9),
	"newMessagingConversations" numeric(38,9),
	"leads" numeric(38,9),
	"purchases" numeric(38,9),
	"purchaseValue" numeric(38,9),
	"comments" numeric(38,9),
	"conversions" numeric(38,9),
	"conversionsValue" numeric(38,9),
	"allConversions" numeric(38,9),
	"tiktokDirectMessageConversations" numeric(38,9),
	"tiktokMessagingAppConversations" numeric(38,9),
	"reach" bigint,
	"frequency" numeric(38,9),
	CONSTRAINT "AdvertisingInsightDaily_pkey" PRIMARY KEY("workspaceId","advertisingAccountId","entityLevel","entityKey","bucketStart")
);
--> statement-breakpoint
CREATE TABLE "AdvertisingInsightHourly" (
	"workspaceId" bigint,
	"network" "advertisingNetwork" NOT NULL,
	"advertisingAccountId" bigint,
	"entityLevel" "advertisingInsightLevel",
	"entityKey" text,
	"bucketStart" timestamp(6) with time zone,
	"providerLocalDate" date NOT NULL,
	"accountTimezone" text NOT NULL,
	"currency" text NOT NULL,
	"metricSetVersion" smallint NOT NULL,
	"dataAsOf" timestamp(6) with time zone NOT NULL,
	"syncedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"spend" numeric(38,9),
	"impressions" bigint,
	"clicksAll" bigint,
	"linkClicks" bigint,
	"messagingConversationsStarted" numeric(38,9),
	"newMessagingConversations" numeric(38,9),
	"leads" numeric(38,9),
	"purchases" numeric(38,9),
	"purchaseValue" numeric(38,9),
	"comments" numeric(38,9),
	"conversions" numeric(38,9),
	"conversionsValue" numeric(38,9),
	"allConversions" numeric(38,9),
	"tiktokDirectMessageConversations" numeric(38,9),
	"tiktokMessagingAppConversations" numeric(38,9),
	"reach" bigint,
	"frequency" numeric(38,9),
	"providerLocalHour" smallint NOT NULL,
	CONSTRAINT "AdvertisingInsightHourly_pkey" PRIMARY KEY("workspaceId","advertisingAccountId","entityLevel","entityKey","bucketStart")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingInsightCoverage_scope_key" ON "AdvertisingInsightCoverage" ("advertisingAccountId","grain","entityLevel","metricSetVersion");--> statement-breakpoint
CREATE INDEX "AdvertisingInsightCoverage_workspaceId_account_idx" ON "AdvertisingInsightCoverage" ("workspaceId","advertisingAccountId");--> statement-breakpoint
CREATE INDEX "AdvertisingInsightCoverage_grain_from_idx" ON "AdvertisingInsightCoverage" ("grain","coveredFromAt","id");--> statement-breakpoint
CREATE INDEX "AdvertisingInsightDaily_account_bucket_idx" ON "AdvertisingInsightDaily" ("workspaceId","advertisingAccountId","bucketStart");--> statement-breakpoint
CREATE INDEX "AdvertisingInsightHourly_account_bucket_idx" ON "AdvertisingInsightHourly" ("workspaceId","advertisingAccountId","bucketStart");--> statement-breakpoint
ALTER TABLE "AdvertisingInsightCoverage" ADD CONSTRAINT "AdvertisingInsightCoverage_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingInsightCoverage" ADD CONSTRAINT "AdvertisingInsightCoverage_account_fkey" FOREIGN KEY ("workspaceId","advertisingAccountId") REFERENCES "AdvertisingAccount"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
-- The two bucket tables are TimescaleDB hypertables by "bucketStart", like "ConversionEvent" and "WebhookDelivery":
-- primary key includes "bucketStart", no foreign keys (a compressed hypertable cannot take cascades; the account link
-- resolves at read time and account deletion / workspace purge drain the rows explicitly).
-- Daily: 30-day chunks, compressed after 35 days (Meta corrects numbers for up to 28 days, so a routine pass never
-- writes into a compressed chunk), whole chunks dropped after 25 months.
-- Hourly: 7-day chunks, compressed after 35 days, whole chunks dropped after 90 days.
SELECT create_hypertable(
  '"AdvertisingInsightDaily"',
  by_range('bucketStart', INTERVAL '30 days'),
  if_not_exists => TRUE
);--> statement-breakpoint
ALTER TABLE "AdvertisingInsightDaily" SET (
  timescaledb.compress = TRUE,
  timescaledb.compress_segmentby = '"workspaceId","advertisingAccountId"',
  timescaledb.compress_orderby = '"entityLevel", "entityKey", "bucketStart" DESC'
);--> statement-breakpoint
SELECT add_compression_policy('"AdvertisingInsightDaily"', INTERVAL '35 days', if_not_exists => TRUE);--> statement-breakpoint
SELECT add_retention_policy('"AdvertisingInsightDaily"', INTERVAL '25 months', if_not_exists => TRUE);--> statement-breakpoint
SELECT create_hypertable(
  '"AdvertisingInsightHourly"',
  by_range('bucketStart', INTERVAL '7 days'),
  if_not_exists => TRUE
);--> statement-breakpoint
ALTER TABLE "AdvertisingInsightHourly" SET (
  timescaledb.compress = TRUE,
  timescaledb.compress_segmentby = '"workspaceId","advertisingAccountId"',
  timescaledb.compress_orderby = '"entityLevel", "entityKey", "bucketStart" DESC'
);--> statement-breakpoint
SELECT add_compression_policy('"AdvertisingInsightHourly"', INTERVAL '35 days', if_not_exists => TRUE);--> statement-breakpoint
SELECT add_retention_policy('"AdvertisingInsightHourly"', INTERVAL '90 days', if_not_exists => TRUE);
