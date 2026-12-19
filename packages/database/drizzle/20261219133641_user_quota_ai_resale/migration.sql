ALTER TABLE "UserQuota" ADD COLUMN "aiResale" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "UserQuota" DROP COLUMN "aiCreditMarkupBps";