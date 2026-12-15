ALTER TYPE "commentAutomationMissReason" ADD VALUE 'contactHasPhoneNumber';--> statement-breakpoint
ALTER TYPE "commentAutomationMissReason" ADD VALUE 'commentHasPhoneNumber';--> statement-breakpoint
ALTER TABLE "CommentAutomation" ADD COLUMN "replyRules" jsonb DEFAULT '[]' NOT NULL;