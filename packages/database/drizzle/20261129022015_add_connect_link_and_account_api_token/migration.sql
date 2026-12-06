CREATE TABLE "AccountApiToken" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"userId" bigint NOT NULL,
	"name" text NOT NULL,
	"permission" "WorkspaceApiTokenPermission" NOT NULL,
	"tokenHash" text NOT NULL CONSTRAINT "AccountApiToken_tokenHash_key" UNIQUE,
	"tokenPrefix" text NOT NULL,
	"scopes" text[] NOT NULL,
	"lastUsedAt" timestamp(6) with time zone,
	"expiresAt" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "ConnectLink" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"provider" text NOT NULL,
	"purpose" text DEFAULT 'connect' NOT NULL,
	"reconnectConnectionId" text,
	"tokenHash" text NOT NULL,
	"tokenPrefix" text NOT NULL,
	"expiresAt" timestamp(6) with time zone NOT NULL,
	"revokedAt" timestamp(6) with time zone,
	"consumedAt" timestamp(6) with time zone,
	"activeSessionId" text,
	"activeBrowserNonceHash" text,
	"issuerUserId" bigint,
	"issuerTokenId" bigint,
	"issuerCredentialId" text,
	"resultConnectionId" text,
	"resultInboxId" text,
	"resultExternalAccountId" text,
	"callbackUrl" text,
	"callbackSecretEncrypted" jsonb,
	"expiredRecordedAt" timestamp(6) with time zone,
	"callbackNextAttemptAt" timestamp(6) with time zone,
	"callbackAttempts" integer DEFAULT 0 NOT NULL,
	"callbackDeliveredAt" timestamp(6) with time zone,
	"callbackGaveUpAt" timestamp(6) with time zone,
	CONSTRAINT "ConnectLink_purpose_check" CHECK ("purpose" IN ('connect', 'reconnect')),
	CONSTRAINT "ConnectLink_reconnect_requires_target_check" CHECK ("purpose" <> 'reconnect' OR "reconnectConnectionId" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "ConnectSession" ADD COLUMN "connectLinkId" bigint;--> statement-breakpoint
CREATE INDEX "AccountApiToken_userId_idx" ON "AccountApiToken" ("userId");--> statement-breakpoint
CREATE INDEX "ConnectLink_workspaceId_idx" ON "ConnectLink" ("workspaceId");--> statement-breakpoint
CREATE INDEX "ConnectLink_issuerUserId_idx" ON "ConnectLink" ("issuerUserId");--> statement-breakpoint
CREATE INDEX "ConnectLink_issuerTokenId_idx" ON "ConnectLink" ("issuerTokenId");--> statement-breakpoint
CREATE INDEX "ConnectLink_expiresAt_idx" ON "ConnectLink" ("expiresAt");--> statement-breakpoint
CREATE UNIQUE INDEX "ConnectLink_tokenHash_key" ON "ConnectLink" ("tokenHash");--> statement-breakpoint
CREATE INDEX "ConnectLink_callbackNextAttemptAt_idx" ON "ConnectLink" ("callbackNextAttemptAt") WHERE "callbackDeliveredAt" IS NULL AND "callbackGaveUpAt" IS NULL;--> statement-breakpoint
CREATE INDEX "ConnectSession_connectLinkId_idx" ON "ConnectSession" ("connectLinkId");--> statement-breakpoint
ALTER TABLE "AccountApiToken" ADD CONSTRAINT "AccountApiToken_userId_User_id_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLink" ADD CONSTRAINT "ConnectLink_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLink" ADD CONSTRAINT "ConnectLink_issuerUserId_User_id_fkey" FOREIGN KEY ("issuerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLink" ADD CONSTRAINT "ConnectLink_issuerTokenId_WorkspaceApiToken_id_fkey" FOREIGN KEY ("issuerTokenId") REFERENCES "WorkspaceApiToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectSession" ADD CONSTRAINT "ConnectSession_connectLinkId_ConnectLink_id_fkey" FOREIGN KEY ("connectLinkId") REFERENCES "ConnectLink"("id") ON DELETE SET NULL ON UPDATE CASCADE;