CREATE TABLE "AdvertisingChangeFeed" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"advertisingAccountId" bigint NOT NULL,
	"status" "advertisingSyncStatus" DEFAULT 'idle'::"advertisingSyncStatus" NOT NULL,
	"queueToken" text,
	"queueExpiresAt" timestamp(6) with time zone,
	"claimToken" text,
	"lastHeartbeatAt" timestamp(6) with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"nextPollAt" timestamp(6) with time zone,
	"completedThrough" timestamp(6) with time zone NOT NULL,
	"lastPolledAt" timestamp(6) with time zone,
	"lastChangeAt" timestamp(6) with time zone,
	"pollIntervalMinutes" integer DEFAULT 10 NOT NULL,
	"lastErrorCategory" text,
	"waitReason" text,
	"reconcileAfterGeneration" integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX "AdvertisingChangeFeed_account_key" ON "AdvertisingChangeFeed" ("advertisingAccountId");--> statement-breakpoint
CREATE INDEX "AdvertisingChangeFeed_workspaceId_account_idx" ON "AdvertisingChangeFeed" ("workspaceId","advertisingAccountId");--> statement-breakpoint
CREATE INDEX "AdvertisingChangeFeed_due_idx" ON "AdvertisingChangeFeed" ("nextPollAt","id") WHERE "status" = 'idle';--> statement-breakpoint
CREATE INDEX "AdvertisingChangeFeed_queued_idx" ON "AdvertisingChangeFeed" ("queueExpiresAt","id") WHERE "status" = 'queued';--> statement-breakpoint
CREATE INDEX "AdvertisingChangeFeed_stalled_idx" ON "AdvertisingChangeFeed" ("lastHeartbeatAt","id") WHERE "status" = 'running';--> statement-breakpoint
ALTER TABLE "AdvertisingChangeFeed" ADD CONSTRAINT "AdvertisingChangeFeed_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdvertisingChangeFeed" ADD CONSTRAINT "AdvertisingChangeFeed_account_fkey" FOREIGN KEY ("workspaceId","advertisingAccountId") REFERENCES "AdvertisingAccount"("workspaceId","id") ON DELETE CASCADE ON UPDATE CASCADE;