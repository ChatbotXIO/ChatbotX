ALTER TABLE "UserQuota" ADD COLUMN "aiCreditLimit" numeric(20,3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "UserQuota" ADD COLUMN "aiCreditUsed" numeric(20,3) DEFAULT '0' NOT NULL;