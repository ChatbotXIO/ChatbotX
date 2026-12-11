CREATE TYPE "reviewProvider" AS ENUM('facebook');--> statement-breakpoint
CREATE TYPE "reviewRecommendation" AS ENUM('positive', 'negative');--> statement-breakpoint
CREATE TABLE "Review" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL,
	"provider" "reviewProvider" NOT NULL,
	"providerReviewKey" text NOT NULL,
	"reviewerExternalId" text,
	"reviewerName" text,
	"recommendation" "reviewRecommendation",
	"rating" smallint,
	"text" text,
	"providerCreatedAt" timestamp(6) with time zone,
	"deletedAt" timestamp(6) with time zone,
	CONSTRAINT "Review_rating_check" CHECK ("rating" BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "Review_inboxId_providerReviewKey_key" ON "Review" ("inboxId","providerReviewKey");--> statement-breakpoint
CREATE INDEX "Review_workspaceId_createdAt_id_idx" ON "Review" ("workspaceId","createdAt" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
-- The foreign keys lock the referenced "Workspace" and "Inbox" briefly: give up after 5s
-- instead of queueing their traffic behind a long transaction.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "Review" ADD CONSTRAINT "Review_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "Review" ADD CONSTRAINT "Review_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;