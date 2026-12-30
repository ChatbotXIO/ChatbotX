CREATE TABLE "IntegrationLeadConnector" (
	"id" bigint PRIMARY KEY,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"workspaceId" bigint NOT NULL,
	"integrationId" bigint NOT NULL,
	"auth" jsonb NOT NULL,
	"locationId" text NOT NULL,
	"companyId" text,
	"locationName" text
);
--> statement-breakpoint
ALTER TABLE "Tenant" ADD COLUMN "leadConnectorName" text;--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationLeadConnector_integrationId_key" ON "IntegrationLeadConnector" ("integrationId");--> statement-breakpoint
CREATE UNIQUE INDEX "IntegrationLeadConnector_workspaceId_key" ON "IntegrationLeadConnector" ("workspaceId");--> statement-breakpoint
ALTER TABLE "IntegrationLeadConnector" ADD CONSTRAINT "IntegrationLeadConnector_workspaceId_Workspace_id_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "IntegrationLeadConnector" ADD CONSTRAINT "IntegrationLeadConnector_integrationId_Integration_id_fkey" FOREIGN KEY ("integrationId") REFERENCES "Integration"("id") ON DELETE CASCADE ON UPDATE CASCADE;