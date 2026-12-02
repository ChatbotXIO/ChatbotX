CREATE TYPE "DecisionCredentialSource" AS ENUM('workspace', 'platform');--> statement-breakpoint
CREATE TYPE "PlatformAiCredentialKind" AS ENUM('agent', 'router');--> statement-breakpoint
CREATE TYPE "PlatformAiCredentialProvider" AS ENUM('openai', 'gemini', 'claude', 'deepseek', 'muse', 'typesafe');--> statement-breakpoint
CREATE TABLE "PlatformAiCredential" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"userId" bigint,
	"kind" "PlatformAiCredentialKind" NOT NULL,
	"provider" "PlatformAiCredentialProvider" NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"secret" jsonb NOT NULL,
	CONSTRAINT "PlatformAiCredential_kind_provider_check" CHECK (("kind" = 'agent' AND "provider" IN ('openai', 'gemini', 'claude', 'deepseek', 'muse')) OR ("kind" = 'router' AND "provider" = 'typesafe'))
);
--> statement-breakpoint
ALTER TABLE "DecisionConnection" ADD COLUMN "credentialSource" "DecisionCredentialSource" DEFAULT 'workspace'::"DecisionCredentialSource" NOT NULL;--> statement-breakpoint
ALTER TABLE "DecisionConnection" ALTER COLUMN "credential" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "PlatformAiCredential_platform_kind_provider_key" ON "PlatformAiCredential" ("kind","provider") WHERE "userId" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "PlatformAiCredential_user_kind_provider_key" ON "PlatformAiCredential" ("userId","kind","provider") WHERE "userId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "PlatformAiCredential_userId_idx" ON "PlatformAiCredential" ("userId");--> statement-breakpoint
ALTER TABLE "PlatformAiCredential" ADD CONSTRAINT "PlatformAiCredential_userId_User_id_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "DecisionConnection" ADD CONSTRAINT "DecisionConnection_credential_source_check" CHECK (("credentialSource" = 'workspace' AND "credential" IS NOT NULL) OR ("credentialSource" = 'platform' AND "credential" IS NULL AND "providerKind" = 'typesafe' AND "endpoint" IS NULL));