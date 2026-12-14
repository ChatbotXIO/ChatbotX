ALTER TABLE "UserQuota" ADD COLUMN "subAccountsLimit" integer;--> statement-breakpoint
ALTER TABLE "UserQuota" ADD COLUMN "subAccountsUsed" integer DEFAULT 0 NOT NULL;