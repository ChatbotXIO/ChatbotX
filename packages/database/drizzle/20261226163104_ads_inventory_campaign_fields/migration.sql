ALTER TABLE "AdvertisingAd" ADD COLUMN "observedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "AdvertisingAdSet" ADD COLUMN "bidAmount" numeric(38,9);--> statement-breakpoint
ALTER TABLE "AdvertisingAdSet" ADD COLUMN "observedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "AdvertisingCampaign" ADD COLUMN "observedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "AdvertisingCampaign" ADD COLUMN "bidStrategy" text;--> statement-breakpoint
ALTER TABLE "AdvertisingCampaign" ADD COLUMN "budgetKey" text;--> statement-breakpoint
ALTER TABLE "AdvertisingCampaign" ADD COLUMN "isBudgetShared" boolean;--> statement-breakpoint
ALTER TABLE "AdvertisingCampaign" ADD COLUMN "budgetReferenceCount" integer;