CREATE TABLE "PlatformAiModelPolicy" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"credentialId" bigint NOT NULL,
	"model" text NOT NULL,
	"capability" text NOT NULL,
	"deductionMessages" integer NOT NULL,
	CONSTRAINT "PlatformAiModelPolicy_capability_check" CHECK ("capability" IN ('chat', 'imageGenerate', 'imageEdit', 'speechToText', 'textToSpeech', 'embedding', 'routerEvaluation', 'imageSegment')),
	CONSTRAINT "PlatformAiModelPolicy_deduction_check" CHECK ("deductionMessages" >= 0 AND ("capability" = 'embedding' OR "deductionMessages" >= 1))
);
--> statement-breakpoint
CREATE INDEX "PlatformAiModelPolicy_credentialId_idx" ON "PlatformAiModelPolicy" ("credentialId");--> statement-breakpoint
CREATE UNIQUE INDEX "PlatformAiModelPolicy_credentialId_model_capability_key" ON "PlatformAiModelPolicy" ("credentialId","model","capability");--> statement-breakpoint
ALTER TABLE "PlatformAiModelPolicy" ADD CONSTRAINT "PlatformAiModelPolicy_credentialId_PlatformAiCredential_id_fkey" FOREIGN KEY ("credentialId") REFERENCES "PlatformAiCredential"("id") ON DELETE CASCADE ON UPDATE CASCADE;