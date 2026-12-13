ALTER TABLE "EcommerceSettings" ADD COLUMN "adSignals" jsonb DEFAULT '{"meta":true}' NOT NULL;--> statement-breakpoint
ALTER TABLE "TiktokEventsConnection" ADD COLUMN "orderPurchaseEnabled" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "TiktokEventsConnection" ADD COLUMN "tokenRefusedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Tenant" DROP COLUMN "platformFeatures";