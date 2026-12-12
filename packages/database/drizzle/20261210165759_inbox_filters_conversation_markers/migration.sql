-- Metadata-only ADD COLUMNs on hot tables still take a brief ACCESS EXCLUSIVE lock: give up after 5s.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "botPauseReason" AS ENUM('manual', 'memberReply', 'flow', 'trigger', 'aiHandoff', 'threadControl');--> statement-breakpoint
CREATE TYPE "sourcePostLiveState" AS ENUM('live', 'notLive');--> statement-breakpoint
CREATE TYPE "threadAiExitReason" AS ENUM('turnedOff', 'handedOver');--> statement-breakpoint
ALTER TABLE "Contact" ADD COLUMN "tagsChangedAt" timestamp(6) with time zone;--> statement-breakpoint
-- Marker for "the phone was cleared on purpose" (member/API clear, flow unset, erasure request).
ALTER TABLE "Contact" ADD COLUMN "phoneNumberClearedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Conversation" ADD COLUMN "firstCustomerMessageAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Conversation" ADD COLUMN "inboxStateChangedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Conversation" ADD COLUMN "privateReplyAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Conversation" ADD COLUMN "orderMarkedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "Conversation" ADD COLUMN "sourcePostLiveState" "sourcePostLiveState";--> statement-breakpoint
ALTER TABLE "Conversation" ADD COLUMN "botPauseReason" "botPauseReason";--> statement-breakpoint
ALTER TABLE "ContactInbox" ADD COLUMN "threadAiExitReason" "threadAiExitReason";
