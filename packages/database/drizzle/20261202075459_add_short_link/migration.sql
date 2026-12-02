CREATE TABLE "ShortLink" (
	"code" text PRIMARY KEY,
	"workspaceId" bigint NOT NULL,
	"contactId" bigint NOT NULL,
	"contactInboxId" bigint,
	"leaderboardId" bigint,
	"minigameId" bigint,
	"miniAppId" bigint,
	"expiresAt" timestamp(6) with time zone NOT NULL,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ShortLink_one_target_check" CHECK (num_nonnulls("leaderboardId", "minigameId", "miniAppId") = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ShortLink_leaderboardId_contactInboxId_key" ON "ShortLink" ("leaderboardId","contactInboxId") WHERE "leaderboardId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ShortLink_minigameId_contactInboxId_key" ON "ShortLink" ("minigameId","contactInboxId") WHERE "minigameId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ShortLink_miniAppId_contactId_key" ON "ShortLink" ("miniAppId","contactId") WHERE "miniAppId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ShortLink_contactInboxId_idx" ON "ShortLink" ("contactInboxId") WHERE "contactInboxId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ShortLink_contactId_idx" ON "ShortLink" ("contactId");--> statement-breakpoint
CREATE INDEX "ShortLink_workspaceId_idx" ON "ShortLink" ("workspaceId");--> statement-breakpoint
ALTER TABLE "ShortLink" ADD CONSTRAINT "ShortLink_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ShortLink" ADD CONSTRAINT "ShortLink_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ShortLink" ADD CONSTRAINT "ShortLink_contactInboxId_ContactInbox_id_fkey" FOREIGN KEY ("contactInboxId") REFERENCES "ContactInbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ShortLink" ADD CONSTRAINT "ShortLink_leaderboardId_Leaderboard_id_fkey" FOREIGN KEY ("leaderboardId") REFERENCES "Leaderboard"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ShortLink" ADD CONSTRAINT "ShortLink_minigameId_Minigame_id_fkey" FOREIGN KEY ("minigameId") REFERENCES "Minigame"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ShortLink" ADD CONSTRAINT "ShortLink_miniAppId_MiniApp_id_fkey" FOREIGN KEY ("miniAppId") REFERENCES "MiniApp"("id") ON DELETE CASCADE ON UPDATE CASCADE;