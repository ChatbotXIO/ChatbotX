CREATE TABLE "FacebookPageHelperAccount" (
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
ALTER TABLE "IntegrationMessenger" ADD COLUMN "commentHelperEnabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "commentHelperForInboxReplies" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "commentHelperFallbackToMainToken" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "FacebookPageHelperAccount_workspaceId_idx" ON "FacebookPageHelperAccount" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "FacebookPageHelperAccount_inboxId_facebookUserId_key" ON "FacebookPageHelperAccount" ("inboxId","facebookUserId");--> statement-breakpoint
ALTER TABLE "FacebookPageHelperAccount" ADD CONSTRAINT "FacebookPageHelperAccount_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "FacebookPageHelperAccount" ADD CONSTRAINT "FacebookPageHelperAccount_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;