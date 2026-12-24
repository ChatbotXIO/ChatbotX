CREATE TYPE "platformAiChargeStatus" AS ENUM('pending', 'settled', 'failed');--> statement-breakpoint
CREATE TABLE "PlatformAiCharge" (
	"callId" text PRIMARY KEY,
	"runId" text NOT NULL,
	"stepIndex" integer DEFAULT 0 NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"retrySource" text,
	"jobId" text,
	"conversationId" bigint,
	"feature" text NOT NULL,
	"tenantId" bigint NOT NULL,
	"workspaceId" bigint NOT NULL,
	"ownerId" bigint NOT NULL,
	"keyOwnerId" bigint,
	"quotaId" bigint,
	"free" boolean NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"providerModelId" text NOT NULL,
	"pricing" jsonb NOT NULL,
	"markupBps" integer NOT NULL,
	"fixedCredits" numeric(20,3),
	"status" "platformAiChargeStatus" DEFAULT 'pending'::"platformAiChargeStatus" NOT NULL,
	"providerRequestId" text,
	"responseModel" text,
	"finishReason" text,
	"providerOutcome" text,
	"businessOutcome" text,
	"failureReason" text,
	"usage" jsonb,
	"costMicroUsd" numeric(38,0),
	"creditsCharged" numeric(20,3),
	"evidenceCredits" numeric(20,3),
	"leaseUntil" timestamp(6) with time zone NOT NULL,
	"createdAt" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"completedAt" timestamp(6) with time zone,
	CONSTRAINT "PlatformAiCharge_payer_check" CHECK ("free" = ("keyOwnerId" IS NOT NULL AND "ownerId" = "keyOwnerId") AND ("free" OR "quotaId" IS NOT NULL)),
	CONSTRAINT "PlatformAiCharge_accounting_check" CHECK (
    ("status" = 'pending' AND "completedAt" IS NULL AND "creditsCharged" IS NULL)
    OR ("status" <> 'pending' AND "completedAt" IS NOT NULL AND "creditsCharged" IS NOT NULL
      AND "creditsCharged" >= 0 AND ("creditsCharged" = 0 OR ("status" = 'settled' AND NOT "free"))))
);
--> statement-breakpoint
CREATE INDEX "PlatformAiCharge_tenant_page_idx" ON "PlatformAiCharge" ("tenantId","createdAt","callId");--> statement-breakpoint
CREATE INDEX "PlatformAiCharge_workspace_page_idx" ON "PlatformAiCharge" ("workspaceId","createdAt","callId");--> statement-breakpoint
CREATE INDEX "PlatformAiCharge_owner_pending_idx" ON "PlatformAiCharge" ("ownerId") WHERE "status" = 'pending' AND NOT "free";--> statement-breakpoint
CREATE INDEX "PlatformAiCharge_recovery_idx" ON "PlatformAiCharge" ("leaseUntil") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "PlatformAiCharge_retention_idx" ON "PlatformAiCharge" ("completedAt") WHERE "completedAt" IS NOT NULL;