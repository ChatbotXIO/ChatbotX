CREATE TABLE "IntegrationSms" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"auth" jsonb NOT NULL,
	"name" text NOT NULL,
	"phoneNumber" text NOT NULL,
	"providerNumberId" text NOT NULL,
	"serviceId" bigint NOT NULL,
	"workspaceId" bigint NOT NULL,
	"inboxId" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "IntegrationSmsService" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"accountSid" text NOT NULL,
	"auth" jsonb NOT NULL,
	"messagingServiceSid" text NOT NULL,
	"webhookBaseUrl" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "Contact" ADD COLUMN "smsOptIn" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "IntegrationSms_workspaceId_idx" ON "IntegrationSms" ("workspaceId");--> statement-breakpoint
CREATE INDEX "IntegrationSms_serviceId_idx" ON "IntegrationSms" ("serviceId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationSms_inboxId_key" ON "IntegrationSms" ("inboxId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationSms_phoneNumber_key" ON "IntegrationSms" ("phoneNumber");--> statement-breakpoint
CREATE INDEX "IntegrationSmsService_workspaceId_idx" ON "IntegrationSmsService" ("workspaceId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationSmsService_workspaceId_accountSid_key" ON "IntegrationSmsService" ("workspaceId","accountSid");--> statement-breakpoint
ALTER TABLE "IntegrationSms" ADD CONSTRAINT "IntegrationSms_serviceId_IntegrationSmsService_id_fkey" FOREIGN KEY ("serviceId") REFERENCES "IntegrationSmsService"("id") ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationSms" ADD CONSTRAINT "IntegrationSms_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationSms" ADD CONSTRAINT "IntegrationSms_inboxId_Inbox_id_fkey" FOREIGN KEY ("inboxId") REFERENCES "Inbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationSmsService" ADD CONSTRAINT "IntegrationSmsService_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;