ALTER TABLE "WorkspaceDeletionRecord" ADD COLUMN "botMessagesTotal" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Backfill once from the snapshot; new records carry the total on insert.
UPDATE "WorkspaceDeletionRecord" r
SET "botMessagesTotal" = COALESCE((
  SELECT SUM((period->>'count')::bigint)
  FROM jsonb_array_elements(r."usageSnapshot"->'botMessages') AS period
), 0)
WHERE jsonb_array_length(COALESCE(r."usageSnapshot"->'botMessages', '[]'::jsonb)) > 0;
