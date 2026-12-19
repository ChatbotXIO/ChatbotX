ALTER TYPE "commentAutomationMissReason" ADD VALUE IF NOT EXISTS 'contactHasPhoneNumber';--> statement-breakpoint
ALTER TYPE "commentAutomationMissReason" ADD VALUE IF NOT EXISTS 'commentHasPhoneNumber';--> statement-breakpoint
ALTER TABLE "CommentAutomation" ADD COLUMN IF NOT EXISTS "replyRules" jsonb DEFAULT '[]' NOT NULL;