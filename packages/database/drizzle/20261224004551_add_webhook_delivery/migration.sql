CREATE TYPE "webhookDeliveryEventType" AS ENUM('message_received', 'message_sent', 'message_read', 'message_failed');--> statement-breakpoint
CREATE TYPE "webhookDeliveryStatus" AS ENUM('pending', 'processing', 'succeeded', 'failed', 'skipped');--> statement-breakpoint
CREATE TABLE "WebhookDelivery" (
	"id" bigint,
	"createdAt" timestamp(6) with time zone DEFAULT date_trunc('milliseconds', now()),
	"workspaceId" bigint NOT NULL,
	"webhookId" bigint NOT NULL,
	"eventType" "webhookDeliveryEventType" NOT NULL,
	"eventId" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "webhookDeliveryStatus" DEFAULT 'pending'::"webhookDeliveryStatus" NOT NULL,
	"attemptCount" integer DEFAULT 0 NOT NULL,
	"nextAttemptAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"claimToken" text,
	"leaseExpiresAt" timestamp(6) with time zone,
	"lastResponseStatus" integer,
	"lastError" text,
	"deliveredAt" timestamp(6) with time zone,
	CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY("id","createdAt")
);
--> statement-breakpoint
ALTER TABLE "Webhook" ADD COLUMN "signingSecret" text;--> statement-breakpoint
ALTER TABLE "Webhook" ADD COLUMN "previousSigningSecret" text;--> statement-breakpoint
ALTER TABLE "Webhook" ADD COLUMN "previousSecretExpiresAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Webhook" ADD COLUMN "pausedUntil" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Webhook" ADD COLUMN "disabledAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Webhook" ADD COLUMN "disabledReason" text;--> statement-breakpoint
CREATE INDEX "WebhookDelivery_eventId_webhookId_createdAt_idx" ON "WebhookDelivery" ("eventId","webhookId","createdAt");--> statement-breakpoint
CREATE INDEX "WebhookDelivery_webhookId_createdAt_id_idx" ON "WebhookDelivery" ("webhookId","createdAt" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "WebhookDelivery_nextAttemptAt_live_idx" ON "WebhookDelivery" ("nextAttemptAt","id") WHERE "status" IN ('pending', 'processing');--> statement-breakpoint
CREATE INDEX "WebhookDelivery_webhookId_nextAttemptAt_live_idx" ON "WebhookDelivery" ("webhookId","nextAttemptAt","id") WHERE "status" IN ('pending', 'processing');--> statement-breakpoint
CREATE INDEX "WebhookDelivery_webhookId_status_createdAt_id_idx" ON "WebhookDelivery" ("webhookId","status","createdAt" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "WebhookDelivery_createdAt_live_idx" ON "WebhookDelivery" ("createdAt") WHERE "status" IN ('pending', 'processing');--> statement-breakpoint
CREATE INDEX "WebhookDelivery_workspaceId_createdAt_idx" ON "WebhookDelivery" ("workspaceId","createdAt" DESC);--> statement-breakpoint
-- WebhookDelivery is a TimescaleDB hypertable, like "Message": primary key (id, createdAt), no foreign keys.
-- 1-day chunks, compressed after 1 day, whole chunks dropped after 3 days (the delivery history window).
-- Rows still pending/processing after 6 hours are expired by the sweeper, so no live row is ever compressed.
SELECT create_hypertable(
  '"WebhookDelivery"',
  by_range('createdAt', INTERVAL '1 day'),
  if_not_exists => TRUE
);--> statement-breakpoint
ALTER TABLE "WebhookDelivery" SET (
  timescaledb.compress = TRUE,
  timescaledb.compress_segmentby = '"workspaceId","webhookId"',
  timescaledb.compress_orderby = '"createdAt" DESC, "id" DESC'
);--> statement-breakpoint
SELECT add_compression_policy('"WebhookDelivery"', INTERVAL '1 day', if_not_exists => TRUE);--> statement-breakpoint
SELECT add_retention_policy('"WebhookDelivery"', INTERVAL '3 days', if_not_exists => TRUE);
