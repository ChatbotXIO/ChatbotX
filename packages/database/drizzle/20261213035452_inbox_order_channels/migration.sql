ALTER TYPE "googleAdsEventSource" ADD VALUE 'order';--> statement-breakpoint
CREATE TABLE "TiktokConversionEvent" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"orderId" bigint,
	"contactId" bigint,
	"eventId" text NOT NULL,
	"eventName" text NOT NULL,
	"value" numeric,
	"currency" text,
	"pixelCode" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"sentAt" timestamp(6) with time zone,
	CONSTRAINT "TiktokConversionEvent_status_check" CHECK ("status" IN ('pending', 'sent', 'failed', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "TiktokEventsConnection" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"pixelCode" text NOT NULL,
	"accessToken" jsonb NOT NULL,
	"testEventCode" text,
	"sendAllOrders" boolean DEFAULT false NOT NULL,
	"tokenRefusedAt" timestamp(6) with time zone,
	"connectedById" bigint
);
--> statement-breakpoint
ALTER TABLE "EcommerceSettings" ADD COLUMN "orderMessageTemplates" jsonb DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "TiktokConversionEvent_workspaceId_eventId_key" ON "TiktokConversionEvent" ("workspaceId","eventId");--> statement-breakpoint
CREATE INDEX "TiktokConversionEvent_workspaceId_createdAt_id_idx" ON "TiktokConversionEvent" ("workspaceId","createdAt" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "TiktokConversionEvent_orderId_idx" ON "TiktokConversionEvent" ("orderId") WHERE "orderId" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "TiktokConversionEvent_contactId_idx" ON "TiktokConversionEvent" ("contactId") WHERE "contactId" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "TiktokEventsConnection_workspaceId_key" ON "TiktokEventsConnection" ("workspaceId");--> statement-breakpoint
CREATE INDEX "TiktokEventsConnection_connectedById_idx" ON "TiktokEventsConnection" ("connectedById") WHERE "connectedById" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "TiktokConversionEvent" ADD CONSTRAINT "TiktokConversionEvent_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "TiktokConversionEvent" ADD CONSTRAINT "TiktokConversionEvent_orderId_Order_id_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "TiktokConversionEvent" ADD CONSTRAINT "TiktokConversionEvent_contactId_Contact_id_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "TiktokEventsConnection" ADD CONSTRAINT "TiktokEventsConnection_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "TiktokEventsConnection" ADD CONSTRAINT "TiktokEventsConnection_connectedById_User_id_fkey" FOREIGN KEY ("connectedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;