ALTER TABLE "CoexistSyncRun" ADD COLUMN "phoneFilledCount" integer;--> statement-breakpoint
ALTER TABLE "CoexistSyncRun" ADD COLUMN "emailFilledCount" integer;--> statement-breakpoint
ALTER TABLE "CoexistSyncRun" ADD COLUMN "limitedCoverageCount" integer;--> statement-breakpoint
ALTER TABLE "CoexistSyncRun" ADD COLUMN "progressCheckpoint" jsonb;