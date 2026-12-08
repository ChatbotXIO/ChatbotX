ALTER TYPE "coexistChannel" ADD VALUE 'zaloPersonal';--> statement-breakpoint
ALTER TABLE "IntegrationZaloPersonal" ADD COLUMN "coexistEnabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "IntegrationZaloPersonal" ADD COLUMN "coexistAiReadsSyncedHistory" boolean DEFAULT false NOT NULL;