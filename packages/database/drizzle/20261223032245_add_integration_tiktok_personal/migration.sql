CREATE TABLE "IntegrationTiktokPersonal" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"auth" jsonb NOT NULL,
	"tiktokUserId" text NOT NULL,
	"name" text NOT NULL,
	"username" text,
	"avatar" text,
	"lastError" text,
	"lastConnectedAt" timestamp(6) with time zone,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "IntegrationTiktokPersonal_workspaceId_idx" ON "IntegrationTiktokPersonal" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationTiktokPersonal_inboxId_key" ON "IntegrationTiktokPersonal" ("inboxId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationTiktokPersonal_tiktokUserId_key" ON "IntegrationTiktokPersonal" ("tiktokUserId");--> statement-breakpoint
ALTER TABLE "IntegrationTiktokPersonal" ADD CONSTRAINT "IntegrationTiktokPersonal_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationTiktokPersonal" ADD CONSTRAINT "IntegrationTiktokPersonal_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;