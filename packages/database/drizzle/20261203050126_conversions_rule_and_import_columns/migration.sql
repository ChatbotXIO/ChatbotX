-- Additive changes to AdsConversionRule, AdsConversionEvent and Import (the rule's value and frequency, the order
-- link column, the send lease, the import cancel/claim columns), plus the new ConversionOrderOccurrence table, in one
-- short transaction. It adds no foreign key to Order or Workspace: the AdsConversionEvent -> Order key is the next
-- migration, the ConversionOrderOccurrence -> Order key and the Order column are in the one after, and the Workspace
-- column is in its own, so each busy table is locked alone and never waits behind another table's lock.
-- The lock_timeout makes a busy table fail the migration instead of queueing writers. Columns are
-- nullable or carry a constant default (no rewrite). Foreign keys and checks are added NOT VALID
-- here and validated in the last migration of this series, under a lock that blocks neither
-- reads nor writes.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "adsConversionRuleValueSource" AS ENUM('none', 'fixed', 'orderTotal');--> statement-breakpoint
CREATE TYPE "adsConversionRuleFrequency" AS ENUM('oncePerDay', 'everyOccurrence');--> statement-breakpoint
CREATE TYPE "adsConversionRuleUpdatedVia" AS ENUM('member', 'api');--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD COLUMN "valueSource" "adsConversionRuleValueSource" DEFAULT 'none'::"adsConversionRuleValueSource" NOT NULL;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD COLUMN "frequency" "adsConversionRuleFrequency" DEFAULT 'oncePerDay'::"adsConversionRuleFrequency" NOT NULL;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD COLUMN "value" numeric;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD COLUMN "createdById" bigint;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD COLUMN "updatedById" bigint;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD COLUMN "updatedVia" "adsConversionRuleUpdatedVia";--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD CONSTRAINT "AdsConversionRule_createdById_User_id_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD CONSTRAINT "AdsConversionRule_updatedById_User_id_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD CONSTRAINT "AdsConversionRule_value_fixed_check" CHECK (("valueSource" = 'fixed') = ("value" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD CONSTRAINT "AdsConversionRule_currency_valueSource_check" CHECK (("valueSource" = 'none') = ("currency" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "AdsConversionRule" ADD CONSTRAINT "AdsConversionRule_value_nonnegative_check" CHECK ("value" IS NULL OR "value" >= 0) NOT VALID;--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" ADD COLUMN "storeOrderId" bigint;--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" ADD COLUMN "capiError" text;--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" ADD COLUMN "claimToken" text;--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" ADD COLUMN "claimedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" ADD COLUMN "sendStartedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "AdsConversionEvent" ADD CONSTRAINT "AdsConversionEvent_sending_requires_claim_check" CHECK ("capiStatus" <> 'sending' OR ("claimToken" IS NOT NULL AND "claimedAt" IS NOT NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "Import" ADD COLUMN "cancelRequestedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Import" ADD COLUMN "claimToken" text;--> statement-breakpoint
ALTER TABLE "Import" ADD COLUMN "resultSummary" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "Import" ADD CONSTRAINT "Import_conversionEvents_inboxId_check" CHECK ("type" <> 'conversionEvents' OR "inboxId" IS NOT NULL) NOT VALID;--> statement-breakpoint
CREATE TABLE "ConversionOrderOccurrence" (
	"workspaceId" bigint,
	"channel" text,
	"metaResourceId" text,
	"orderId" bigint,
	"eventType" "adsConversionEventType",
	"source" "conversionSource" NOT NULL,
	"originStore" "conversionOriginStore" NOT NULL,
	"originId" bigint NOT NULL,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ConversionOrderOccurrence_pkey" PRIMARY KEY("workspaceId","channel","metaResourceId","orderId","eventType")
);--> statement-breakpoint
CREATE INDEX "ConversionOrderOccurrence_orderId_idx" ON "ConversionOrderOccurrence" ("orderId");
