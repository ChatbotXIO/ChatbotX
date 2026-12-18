CREATE TABLE IF NOT EXISTS "FacebookPageHelperAccount" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"pageId" text NOT NULL,
	"facebookUserId" text NOT NULL,
	"facebookUserName" text NOT NULL,
	"auth" jsonb NOT NULL,
	"tokenExpiresAt" timestamp(6) with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"cooldownUntil" timestamp(6) with time zone,
	"lastError" text,
	"lastUsedAt" timestamp(6) with time zone,
	"useCount" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "FacebookPageHelperInvite" (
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
ALTER TABLE "IntegrationMessenger" ADD COLUMN IF NOT EXISTS "commentHelperEnabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN IF NOT EXISTS "commentHelperForInboxReplies" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN IF NOT EXISTS "commentHelperFallbackToMainToken" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "FacebookPageHelperAccount_workspaceId_idx" ON "FacebookPageHelperAccount" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "FacebookPageHelperAccount_inboxId_facebookUserId_key" ON "FacebookPageHelperAccount" ("inboxId","facebookUserId");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "FacebookPageHelperInvite_tokenHash_key" ON "FacebookPageHelperInvite" ("tokenHash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "FacebookPageHelperInvite_workspaceId_idx" ON "FacebookPageHelperInvite" ("workspaceId");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "FacebookPageHelperInvite_inboxId_idx" ON "FacebookPageHelperInvite" ("inboxId");--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "FacebookPageHelperAccount" ADD CONSTRAINT "FacebookPageHelperAccount_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "FacebookPageHelperAccount" ADD CONSTRAINT "FacebookPageHelperAccount_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "FacebookPageHelperInvite" ADD CONSTRAINT "FacebookPageHelperInvite_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "FacebookPageHelperInvite" ADD CONSTRAINT "FacebookPageHelperInvite_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN null;
END $$;