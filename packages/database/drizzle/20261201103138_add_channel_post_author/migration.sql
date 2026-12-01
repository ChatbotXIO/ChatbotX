CREATE TABLE "ChannelPostAuthor" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"externalId" text NOT NULL,
	"avatar" text,
	"avatarFetchedAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ChannelPostAuthor_inboxId_externalId_key" ON "ChannelPostAuthor" ("inboxId","externalId");--> statement-breakpoint
CREATE INDEX "ChannelPostAuthor_workspaceId_idx" ON "ChannelPostAuthor" ("workspaceId");--> statement-breakpoint
ALTER TABLE "ChannelPostAuthor" ADD CONSTRAINT "ChannelPostAuthor_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ChannelPostAuthor" ADD CONSTRAINT "ChannelPostAuthor_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;