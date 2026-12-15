-- Channel order activity (orders created in a channel's own inbox): the
-- activity type and the `inbox` reference type (the page the order was made in).
-- Forward-only: PostgreSQL cannot drop an enum value, so a rolled-back app
-- version simply ignores the extra values. Kept apart from the migration that
-- uses them (the pair CHECK), because a new enum value cannot be used in the
-- transaction that adds it.
ALTER TYPE "contactActivityType" ADD VALUE IF NOT EXISTS 'channelOrderCreated';--> statement-breakpoint
ALTER TYPE "contactActivityReferenceType" ADD VALUE IF NOT EXISTS 'inbox';
