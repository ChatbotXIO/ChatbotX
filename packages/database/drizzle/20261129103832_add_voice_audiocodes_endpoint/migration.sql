CREATE TABLE "VoiceAudioCodesEndpoint" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"tokenHash" text NOT NULL,
	"tokenPrefix" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "VoiceAudioCodesEndpoint_workspaceId_key" ON "VoiceAudioCodesEndpoint" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "VoiceAudioCodesEndpoint_tokenHash_key" ON "VoiceAudioCodesEndpoint" ("tokenHash");--> statement-breakpoint
ALTER TABLE "VoiceAudioCodesEndpoint" ADD CONSTRAINT "VoiceAudioCodesEndpoint_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;