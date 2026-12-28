-- Existing workspaces keep false, so a deploy never starts spending their AI credit.
ALTER TABLE "Workspace" ADD COLUMN "aiPlatformFallback" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "Workspace" ALTER COLUMN "aiPlatformFallback" SET DEFAULT true;