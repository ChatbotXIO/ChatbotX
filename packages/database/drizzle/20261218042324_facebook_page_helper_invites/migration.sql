CREATE TABLE "FacebookPageHelperInvite" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"tokenHash" text NOT NULL,
	"expiresAt" timestamp(6) with time zone NOT NULL,
	"usedAt" timestamp(6) with time zone,
	"revokedAt" timestamp(6) with time zone,
	"usedByFacebookUserId" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "FacebookPageHelperInvite_tokenHash_key" ON "FacebookPageHelperInvite" ("tokenHash");--> statement-breakpoint
CREATE INDEX "FacebookPageHelperInvite_workspaceId_idx" ON "FacebookPageHelperInvite" ("workspaceId");--> statement-breakpoint
CREATE INDEX "FacebookPageHelperInvite_inboxId_idx" ON "FacebookPageHelperInvite" ("inboxId");--> statement-breakpoint
ALTER TABLE "FacebookPageHelperInvite" ADD CONSTRAINT "FacebookPageHelperInvite_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "FacebookPageHelperInvite" ADD CONSTRAINT "FacebookPageHelperInvite_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;