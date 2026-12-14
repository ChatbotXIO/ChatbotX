ALTER TABLE "UserQuota" ADD COLUMN "aiCreditLimitMillis" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "UserQuota" ADD COLUMN "aiCreditUsedMillis" bigint DEFAULT 0 NOT NULL;