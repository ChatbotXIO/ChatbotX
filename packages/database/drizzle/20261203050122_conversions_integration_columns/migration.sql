-- Additive changes to the three channel integration tables, in their own short transaction so the locks are held for
-- as little time as possible and never stack with another table's. The lock_timeout makes a busy
-- table fail the migration instead of queueing writers. Columns are nullable or carry a constant
-- default (no rewrite). Foreign keys and checks are added NOT VALID here and validated in the
-- last migration of this series, under a lock that blocks neither reads nor writes.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "metaCapiSetupFailureCode" AS ENUM('cancelled', 'notFound', 'pageNotFound', 'accountNotFound', 'datasetFailed', 'sessionExpired', 'failed', 'noScope', 'tokenInvalid', 'testFailed');--> statement-breakpoint
CREATE TYPE "metaCapiConnectionMethod" AS ENUM('facebookLogin', 'customDataset');--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiSettingsUpdatedById" bigint;--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiSettingsUpdatedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiLastTestedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiLastTestSucceededAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiLastTestFailureCode" "metaCapiSetupFailureCode";--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiLastConnectFailedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiLastConnectFailureCode" "metaCapiSetupFailureCode";--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiConnectionMethod" "metaCapiConnectionMethod";--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiLastSentAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD COLUMN "capiBusinessId" text;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiSettingsUpdatedById" bigint;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiSettingsUpdatedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiLastTestedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiLastTestSucceededAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiLastTestFailureCode" "metaCapiSetupFailureCode";--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiLastConnectFailedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiLastConnectFailureCode" "metaCapiSetupFailureCode";--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiConnectionMethod" "metaCapiConnectionMethod";--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiLastSentAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD COLUMN "capiBusinessId" text;--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "capiSettingsUpdatedById" bigint;--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "capiSettingsUpdatedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "capiLastTestedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "capiLastTestSucceededAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "capiLastTestFailureCode" "metaCapiSetupFailureCode";--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "capiLastConnectFailedAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "capiLastConnectFailureCode" "metaCapiSetupFailureCode";--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "capiConnectionMethod" "metaCapiConnectionMethod";--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD COLUMN "capiLastSentAt" timestamp(6) with time zone;--> statement-breakpoint
ALTER TABLE "IntegrationInstagram" ADD CONSTRAINT "IntegrationInstagram_capiSettingsUpdatedById_User_id_fkey" FOREIGN KEY ("capiSettingsUpdatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "IntegrationMessenger" ADD CONSTRAINT "IntegrationMessenger_capiSettingsUpdatedById_User_id_fkey" FOREIGN KEY ("capiSettingsUpdatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;--> statement-breakpoint
ALTER TABLE "IntegrationWhatsapp" ADD CONSTRAINT "IntegrationWhatsapp_capiSettingsUpdatedById_User_id_fkey" FOREIGN KEY ("capiSettingsUpdatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
