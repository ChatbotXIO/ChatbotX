CREATE TABLE "ConnectLinkBundleAccount" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"bundleId" bigint NOT NULL,
	"provider" text NOT NULL,
	"connectionId" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ConnectLinkBundle" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"name" text NOT NULL,
	"providers" text[] NOT NULL,
	"tokenHash" text NOT NULL,
	"tokenEncrypted" jsonb,
	"expiresAt" timestamp(6) with time zone,
	"revokedAt" timestamp(6) with time zone,
	"lastOpenedAt" timestamp(6) with time zone,
	"revision" integer DEFAULT 1 NOT NULL,
	"issuerUserId" bigint,
	"issuerTokenId" bigint,
	"issuerCredentialId" text
);
--> statement-breakpoint
ALTER TABLE "ConnectLink" ADD COLUMN "bundleId" bigint;--> statement-breakpoint
ALTER TABLE "ConnectLink" ADD COLUMN "bundleAttemptTokenHash" text;--> statement-breakpoint
CREATE INDEX "ConnectLink_workspaceId_bundleId_idx" ON "ConnectLink" ("workspaceId","bundleId") WHERE "bundleId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConnectLink_bundle_unfinished_idx" ON "ConnectLink" ("workspaceId","bundleId","expiresAt") WHERE "bundleId" IS NOT NULL AND "consumedAt" IS NULL AND "revokedAt" IS NULL AND "expiredRecordedAt" IS NULL;--> statement-breakpoint
CREATE INDEX "ConnectLink_legacy_unrecorded_expiry_idx" ON "ConnectLink" ("expiresAt") WHERE "bundleId" IS NULL AND "expiredRecordedAt" IS NULL AND "consumedAt" IS NULL AND "revokedAt" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ConnectLink_bundleId_attemptTokenHash_key" ON "ConnectLink" ("bundleId","bundleAttemptTokenHash") WHERE "bundleAttemptTokenHash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ConnectLinkBundleAccount_bundle_connection_key" ON "ConnectLinkBundleAccount" ("workspaceId","bundleId","connectionId");--> statement-breakpoint
CREATE INDEX "ConnectLinkBundleAccount_bundle_id_idx" ON "ConnectLinkBundleAccount" ("workspaceId","bundleId","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ConnectLinkBundleAccount_connectionId_idx" ON "ConnectLinkBundleAccount" ("connectionId");--> statement-breakpoint
CREATE UNIQUE INDEX "ConnectLinkBundle_workspaceId_id_key" ON "ConnectLinkBundle" ("workspaceId","id");--> statement-breakpoint
CREATE UNIQUE INDEX "ConnectLinkBundle_tokenHash_key" ON "ConnectLinkBundle" ("tokenHash");--> statement-breakpoint
CREATE INDEX "ConnectLinkBundle_issuerUserId_idx" ON "ConnectLinkBundle" ("issuerUserId") WHERE "issuerUserId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConnectLinkBundle_issuerTokenId_idx" ON "ConnectLinkBundle" ("issuerTokenId") WHERE "issuerTokenId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConnectLinkBundle_issuerCredentialId_idx" ON "ConnectLinkBundle" ("issuerCredentialId") WHERE "issuerCredentialId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConnectLinkBundle_expiresAt_idx" ON "ConnectLinkBundle" ("expiresAt") WHERE "expiresAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConnectLinkBundle_revokedAt_idx" ON "ConnectLinkBundle" ("revokedAt") WHERE "revokedAt" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ConnectLinkBundle_expiredToken_idx" ON "ConnectLinkBundle" ("expiresAt") WHERE "tokenEncrypted" IS NOT NULL AND "revokedAt" IS NULL AND "expiresAt" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "ConnectLink" ADD CONSTRAINT "ConnectLink_workspaceId_bundleId_fkey" FOREIGN KEY ("workspaceId","bundleId") REFERENCES "ConnectLinkBundle"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLinkBundleAccount" ADD CONSTRAINT "ConnectLinkBundleAccount_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLinkBundleAccount" ADD CONSTRAINT "ConnectLinkBundleAccount_connectionId_Connection_id_fkey" FOREIGN KEY ("connectionId") REFERENCES "Connection"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLinkBundleAccount" ADD CONSTRAINT "ConnectLinkBundleAccount_workspaceId_bundleId_fkey" FOREIGN KEY ("workspaceId","bundleId") REFERENCES "ConnectLinkBundle"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLinkBundle" ADD CONSTRAINT "ConnectLinkBundle_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLinkBundle" ADD CONSTRAINT "ConnectLinkBundle_issuerUserId_User_id_fkey" FOREIGN KEY ("issuerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLinkBundle" ADD CONSTRAINT "ConnectLinkBundle_issuerTokenId_WorkspaceApiToken_id_fkey" FOREIGN KEY ("issuerTokenId") REFERENCES "WorkspaceApiToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "ConnectLink" ADD CONSTRAINT "ConnectLink_attempt_requires_bundle_check" CHECK ("bundleAttemptTokenHash" IS NULL OR "bundleId" IS NOT NULL);