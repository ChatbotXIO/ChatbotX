CREATE TABLE "DeploymentQuota" (
	"id" text PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"syncedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspacesUsed" integer DEFAULT 0 NOT NULL,
	"channelsUsed" integer DEFAULT 0 NOT NULL,
	"teamMembersUsed" integer DEFAULT 0 NOT NULL,
	"contactsUsed" integer DEFAULT 0 NOT NULL,
	"macUsed" integer DEFAULT 0 NOT NULL,
	"botMessagesUsed" integer DEFAULT 0 NOT NULL,
	"monthlyBotMessagesUsed" integer DEFAULT 0 NOT NULL,
	"periodStart" timestamp(6) with time zone,
	"periodEnd" timestamp(6) with time zone
);
--> statement-breakpoint
CREATE TABLE "DeploymentUsagePeriod" (
	"licenseId" text,
	"periodStart" timestamp(6) with time zone,
	"periodEnd" timestamp(6) with time zone NOT NULL,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"observedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspacesPeak" integer DEFAULT 0 NOT NULL,
	"channelsPeak" integer DEFAULT 0 NOT NULL,
	"teamMembersPeak" integer DEFAULT 0 NOT NULL,
	"macUsed" integer DEFAULT 0 NOT NULL,
	"monthlyBotMessagesUsed" integer DEFAULT 0 NOT NULL,
	"botMessagesUsed" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "DeploymentUsagePeriod_pkey" PRIMARY KEY("licenseId","periodStart")
);
--> statement-breakpoint
CREATE TABLE "InstanceSetting" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"key" text NOT NULL,
	"value" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "InstanceSetting_key_key" ON "InstanceSetting" ("key");