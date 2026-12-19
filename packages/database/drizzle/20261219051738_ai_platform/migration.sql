CREATE TABLE "PlatformAiModel" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"userId" bigint,
	"provider" text NOT NULL,
	"modelKey" text NOT NULL,
	"name" text NOT NULL,
	"providerModelId" text NOT NULL,
	"capabilities" jsonb DEFAULT '[]' NOT NULL,
	"suggestedDefaultFor" jsonb DEFAULT '[]' NOT NULL,
	"isEnabled" boolean DEFAULT false NOT NULL,
	"pricing" jsonb,
	"position" integer DEFAULT 0 NOT NULL,
	"retirementDate" date,
	"deletedAt" timestamp(6) with time zone,
	CONSTRAINT "PlatformAiModel_enabled_pricing_check" CHECK (NOT "isEnabled" OR ("pricing" IS NOT NULL AND jsonb_typeof("pricing") = 'object' AND "deletedAt" IS NULL)),
	CONSTRAINT "PlatformAiModel_provider_check" CHECK ("provider" IN ('openai', 'gemini', 'claude', 'deepseek'))
);
--> statement-breakpoint
CREATE TABLE "PlatformAiProvider" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"userId" bigint,
	"provider" text NOT NULL,
	"secret" jsonb,
	"isActive" boolean DEFAULT false NOT NULL,
	"defaultModels" jsonb DEFAULT '{}' NOT NULL,
	CONSTRAINT "PlatformAiProvider_active_secret_check" CHECK (NOT "isActive" OR "secret" IS NOT NULL),
	CONSTRAINT "PlatformAiProvider_provider_check" CHECK ("provider" IN ('openai', 'gemini', 'claude', 'deepseek'))
);
--> statement-breakpoint
CREATE TABLE "PlatformAiUsageDaily" (
	"day" date,
	"tenantId" bigint,
	"ownerId" bigint,
	"workspaceId" bigint,
	"provider" text,
	"modelKey" text,
	"calls" integer DEFAULT 0 NOT NULL,
	"inputTokens" bigint DEFAULT 0 NOT NULL,
	"outputTokens" bigint DEFAULT 0 NOT NULL,
	"audioDurationMs" bigint DEFAULT 0 NOT NULL,
	"costMicroUsd" bigint DEFAULT 0 NOT NULL,
	"creditsCharged" numeric(20,3) DEFAULT '0' NOT NULL,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "PlatformAiUsageDaily_pkey" PRIMARY KEY("day","tenantId","ownerId","workspaceId","provider","modelKey")
);
--> statement-breakpoint
ALTER TABLE "AIConversationSource" ADD COLUMN "embeddingModelKey" text;--> statement-breakpoint
ALTER TABLE "AIFile" ADD COLUMN "embeddingModelKey" text;--> statement-breakpoint
ALTER TABLE "Tenant" ADD COLUMN "aiCreditMarkupBps" integer DEFAULT 3000 NOT NULL;--> statement-breakpoint
ALTER TABLE "Workspace" ADD COLUMN "aiPlatformEnabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "PlatformAiModel_platform_provider_modelKey_key" ON "PlatformAiModel" ("provider","modelKey") WHERE "userId" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "PlatformAiModel_user_provider_modelKey_key" ON "PlatformAiModel" ("userId","provider","modelKey") WHERE "userId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "PlatformAiModel_userId_provider_position_idx" ON "PlatformAiModel" ("userId","provider","position");--> statement-breakpoint
CREATE UNIQUE INDEX "PlatformAiProvider_platform_provider_key" ON "PlatformAiProvider" ("provider") WHERE "userId" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "PlatformAiProvider_user_provider_key" ON "PlatformAiProvider" ("userId","provider") WHERE "userId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "PlatformAiProvider_platform_active_key" ON "PlatformAiProvider" ("isActive") WHERE "userId" IS NULL AND "isActive";--> statement-breakpoint
CREATE UNIQUE INDEX "PlatformAiProvider_user_active_key" ON "PlatformAiProvider" ("userId") WHERE "userId" IS NOT NULL AND "isActive";--> statement-breakpoint
CREATE INDEX "PlatformAiProvider_userId_idx" ON "PlatformAiProvider" ("userId");--> statement-breakpoint
CREATE INDEX "PlatformAiUsageDaily_tenantId_day_idx" ON "PlatformAiUsageDaily" ("tenantId","day");--> statement-breakpoint
CREATE INDEX "PlatformAiUsageDaily_ownerId_day_idx" ON "PlatformAiUsageDaily" ("ownerId","day");--> statement-breakpoint
ALTER TABLE "PlatformAiModel" ADD CONSTRAINT "PlatformAiModel_userId_User_id_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "PlatformAiProvider" ADD CONSTRAINT "PlatformAiProvider_userId_User_id_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_aiCreditMarkupBps_check" CHECK ("aiCreditMarkupBps" BETWEEN 0 AND 100000);