CREATE TABLE "LeaderboardViewLink" (
	"leaderboardId" bigint,
	"contactInboxId" bigint,
	"contactId" bigint NOT NULL,
	"workspaceId" bigint NOT NULL,
	"code" text NOT NULL,
	"expiresAt" timestamp(6) with time zone NOT NULL,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "LeaderboardViewLink_pkey" PRIMARY KEY("leaderboardId","contactInboxId")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "LeaderboardViewLink_code_key" ON "LeaderboardViewLink" ("code");--> statement-breakpoint
CREATE INDEX "LeaderboardViewLink_contactInboxId_idx" ON "LeaderboardViewLink" ("contactInboxId");--> statement-breakpoint
CREATE INDEX "LeaderboardViewLink_contactId_idx" ON "LeaderboardViewLink" ("contactId");--> statement-breakpoint
CREATE INDEX "LeaderboardViewLink_workspaceId_idx" ON "LeaderboardViewLink" ("workspaceId");--> statement-breakpoint
ALTER TABLE "LeaderboardViewLink" ADD CONSTRAINT "LeaderboardViewLink_leaderboardId_Leaderboard_id_fkey" FOREIGN KEY ("leaderboardId") REFERENCES "Leaderboard"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "LeaderboardViewLink" ADD CONSTRAINT "LeaderboardViewLink_contactInboxId_ContactInbox_id_fkey" FOREIGN KEY ("contactInboxId") REFERENCES "ContactInbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "LeaderboardViewLink" ADD CONSTRAINT "LeaderboardViewLink_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "LeaderboardViewLink" ADD CONSTRAINT "LeaderboardViewLink_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;