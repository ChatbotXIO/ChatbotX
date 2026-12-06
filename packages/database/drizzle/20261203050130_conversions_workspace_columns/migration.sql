-- Additive change to Workspace only, in its own short transaction so its lock never stacks with another busy
-- table's: a column with a constant default (no rewrite) and the Workspace foreign keys of the new tables
-- (the order-occurrence ledger and the conversion stat, marker, claim, contact and idempotency tables;
-- ConversionEvent's is plain, in the history migration), added valid (their tables are created
-- empty in this series). The lock_timeout makes a busy Workspace
-- fail the migration instead of queueing writers.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "orderEventDedup" AS ENUM('oncePerOrder', 'perSource');--> statement-breakpoint
ALTER TABLE "Workspace" ADD COLUMN "orderEventDedup" "orderEventDedup" DEFAULT 'oncePerOrder'::"orderEventDedup" NOT NULL;--> statement-breakpoint
ALTER TABLE "ConversionOrderOccurrence" ADD CONSTRAINT "ConversionOrderOccurrence_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversionDailyStat" ADD CONSTRAINT "ConversionDailyStat_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversionStatDirty" ADD CONSTRAINT "ConversionStatDirty_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ContactConversion" ADD CONSTRAINT "ContactConversion_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversionStatClaim" ADD CONSTRAINT "ConversionStatClaim_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConversionIdempotencyKey" ADD CONSTRAINT "ConversionIdempotencyKey_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;