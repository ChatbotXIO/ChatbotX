SET LOCAL lock_timeout = '5s';--> statement-breakpoint
-- Marker for "the phone was cleared on purpose" (member/API clear, flow unset,
-- erasure request). Nullable, no default, no index, no backfill: a
-- metadata-only ADD COLUMN that rewrites no row. It still takes a brief
-- ACCESS EXCLUSIVE lock on "Contact", hence the lock_timeout above (retry the
-- deploy if it times out).
ALTER TABLE "Contact" ADD COLUMN "phoneNumberClearedAt" timestamp(6) with time zone;
