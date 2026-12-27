CREATE TABLE "AdsDismissedAdvice" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"network" text NOT NULL,
	"level" text NOT NULL,
	"objectKey" text NOT NULL,
	"adviceKey" text NOT NULL,
	"dismissedByUserId" bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX "AdsDismissedAdvice_workspaceId_object_advice_key" ON "AdsDismissedAdvice" ("workspaceId","network","level","objectKey","adviceKey");--> statement-breakpoint
CREATE INDEX "AdsDismissedAdvice_dismissedByUserId_idx" ON "AdsDismissedAdvice" ("dismissedByUserId");--> statement-breakpoint
ALTER TABLE "AdsDismissedAdvice" ADD CONSTRAINT "AdsDismissedAdvice_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsDismissedAdvice" ADD CONSTRAINT "AdsDismissedAdvice_dismissedByUserId_User_id_fkey" FOREIGN KEY ("dismissedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;