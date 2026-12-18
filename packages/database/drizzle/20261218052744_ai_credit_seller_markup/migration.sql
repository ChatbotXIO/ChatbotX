ALTER TABLE "UserQuota" ADD COLUMN "aiCreditMarkupBps" integer;--> statement-breakpoint
ALTER TABLE "UserQuota" ALTER COLUMN "aiCreditLimit" SET DATA TYPE numeric(23,6) USING "aiCreditLimit"::numeric(23,6);--> statement-breakpoint
ALTER TABLE "UserQuota" ALTER COLUMN "aiCreditUsed" SET DATA TYPE numeric(23,6) USING "aiCreditUsed"::numeric(23,6);