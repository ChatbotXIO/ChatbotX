ALTER TYPE "coexistChannel" ADD VALUE 'tiktokPersonal';--> statement-breakpoint
ALTER TABLE "IntegrationTiktokPersonal" ADD COLUMN "coexistEnabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "IntegrationTiktokPersonal" ADD COLUMN "coexistAiReadsSyncedHistory" boolean DEFAULT false NOT NULL;