CREATE TABLE "IntegrationVoice" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"auth" jsonb NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"phoneNumber" text NOT NULL,
	"providerNumberId" text,
	"previousVoiceConfig" jsonb,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "IntegrationVoice_workspaceId_idx" ON "IntegrationVoice" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationVoice_inboxId_key" ON "IntegrationVoice" ("inboxId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationVoice_phoneNumber_key" ON "IntegrationVoice" ("phoneNumber");--> statement-breakpoint
ALTER TABLE "IntegrationVoice" ADD CONSTRAINT "IntegrationVoice_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationVoice" ADD CONSTRAINT "IntegrationVoice_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;