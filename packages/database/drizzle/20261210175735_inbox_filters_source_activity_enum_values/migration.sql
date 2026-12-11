-- Conversation-source activity types and reference types (inbox filters, PR 5a).
-- Forward-only: PostgreSQL cannot drop an enum value, so a rolled-back app
-- version simply ignores the extra values. Kept apart from the migration that
-- uses them (the pair CHECK and the text-reference table), because a new enum
-- value cannot be used in the transaction that adds it.
ALTER TYPE "contactActivityType" ADD VALUE IF NOT EXISTS 'webPageVisited';--> statement-breakpoint
ALTER TYPE "contactActivityType" ADD VALUE IF NOT EXISTS 'privateReplyReceived';--> statement-breakpoint
ALTER TYPE "contactActivityType" ADD VALUE IF NOT EXISTS 'originatedFrom';--> statement-breakpoint
ALTER TYPE "contactActivityReferenceType" ADD VALUE IF NOT EXISTS 'adProvider';--> statement-breakpoint
ALTER TYPE "contactActivityReferenceType" ADD VALUE IF NOT EXISTS 'webPage';--> statement-breakpoint
ALTER TYPE "contactActivityReferenceType" ADD VALUE IF NOT EXISTS 'webParam';--> statement-breakpoint
ALTER TYPE "contactActivityReferenceType" ADD VALUE IF NOT EXISTS 'channelPost';
