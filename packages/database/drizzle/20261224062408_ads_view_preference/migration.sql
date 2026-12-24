CREATE TABLE "AdsViewPreference" (
	"workspaceId" bigint,
	"userId" bigint,
	"columns" jsonb,
	"overviewCards" jsonb,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "AdsViewPreference_pkey" PRIMARY KEY("workspaceId","userId")
);
--> statement-breakpoint
CREATE INDEX "AdsViewPreference_userId_idx" ON "AdsViewPreference" ("userId");--> statement-breakpoint
ALTER TABLE "AdsViewPreference" ADD CONSTRAINT "AdsViewPreference_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsViewPreference" ADD CONSTRAINT "AdsViewPreference_userId_User_id_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;