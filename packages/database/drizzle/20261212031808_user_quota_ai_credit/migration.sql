ALTER TABLE "UserQuota" ADD COLUMN "aiCreditLimitMicros" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "UserQuota" ADD COLUMN "aiCreditUsedMicros" bigint DEFAULT 0 NOT NULL;