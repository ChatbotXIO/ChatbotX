CREATE TABLE "PlatformAiUsageDaily" (
	"day" date,
	"ownerId" bigint,
	"credentialId" bigint,
	"chargeMode" text,
	"provider" text,
	"model" text,
	"capability" text,
	"chargedRequests" integer DEFAULT 0 NOT NULL,
	"releasedRequests" integer DEFAULT 0 NOT NULL,
	"unknownRequests" integer DEFAULT 0 NOT NULL,
	"deductionTotal" bigint DEFAULT 0 NOT NULL,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "PlatformAiUsageDaily_pkey" PRIMARY KEY("day","ownerId","credentialId","chargeMode","provider","model","capability")
);
--> statement-breakpoint
CREATE INDEX "PlatformAiUsageDaily_ownerId_day_idx" ON "PlatformAiUsageDaily" ("ownerId","day");