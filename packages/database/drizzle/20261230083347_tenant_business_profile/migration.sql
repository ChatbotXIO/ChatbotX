CREATE TABLE "TenantBusinessProfile" (
	"tenantId" bigint PRIMARY KEY,
	"legalName" text,
	"registeredAddress" text,
	"countryCode" text,
	"registrationNumber" text,
	"contactEmail" text,
	"legalPagesPublishedAt" timestamp(6) with time zone,
	"legalPagesLinkedAt" timestamp(6) with time zone,
	"legalPagesUpdatedAt" timestamp(6) with time zone,
	"createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	"updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "TenantBusinessProfile_publishable_check" CHECK (("legalPagesPublishedAt" IS NULL OR "contactEmail" IS NOT NULL) AND ("legalPagesLinkedAt" IS NULL OR "legalPagesPublishedAt" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "TenantBusinessProfile" ADD CONSTRAINT "TenantBusinessProfile_tenantId_Tenant_id_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;