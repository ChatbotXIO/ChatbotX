-- A metadata-only ADD COLUMN on a hot table still takes a brief ACCESS EXCLUSIVE lock: give up after 5s.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "threadAiExitReason" AS ENUM('turnedOff', 'handedOver');--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "threadAiExitReason" "threadAiExitReason";