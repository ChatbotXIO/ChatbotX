CREATE TABLE "AdsSavedView" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"ownerUserId" bigint,
	"name" text NOT NULL,
	"config" jsonb NOT NULL,
	CONSTRAINT "AdsSavedView_name_check" CHECK ("name" = btrim("name") AND char_length("name") BETWEEN 1 AND 80)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "AdsSavedView_workspaceId_scope_name_key" ON "AdsSavedView" ("workspaceId",coalesce("ownerUserId", 0),lower("name"));--> statement-breakpoint
CREATE INDEX "AdsSavedView_ownerUserId_idx" ON "AdsSavedView" ("ownerUserId") WHERE "ownerUserId" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "AdsSavedView" ADD CONSTRAINT "AdsSavedView_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "AdsSavedView" ADD CONSTRAINT "AdsSavedView_ownerUserId_User_id_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;