import { sql } from "drizzle-orm"
import { check, pgTable, text, timestamp } from "drizzle-orm/pg-core"
import { bigintAsString, timestampConfig } from "../../partials/shared"
import { tenantModel } from "./tenant"

/**
 * The legal identity of a white-label tenant (1:1 with `Tenant`), kept off the
 * cached, widely read `Tenant` row. The first consumer is the hosted legal
 * pages; every field is nullable because the service stores blanks as null.
 * `legalPagesPublishedAt` null = not published; `legalPagesLinkedAt` is the
 * choice to link them from the sign-up page (never a copied URL);
 * `legalPagesUpdatedAt` moves only when a detail shown on the pages changes.
 * The CHECK is the last guard against an incomplete page going live.
 */
export const tenantBusinessProfileModel = pgTable(
  "TenantBusinessProfile",
  {
    tenantId: bigintAsString()
      .primaryKey()
      .references(() => tenantModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    legalName: text(),
    registeredAddress: text(),
    countryCode: text(),
    registrationNumber: text(),
    contactEmail: text(),
    legalPagesPublishedAt: timestamp(timestampConfig),
    legalPagesLinkedAt: timestamp(timestampConfig),
    legalPagesUpdatedAt: timestamp(timestampConfig),
    createdAt: timestamp(timestampConfig).defaultNow().notNull(),
    updatedAt: timestamp(timestampConfig)
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`CURRENT_TIMESTAMP`),
  },
  (table) => [
    check(
      "TenantBusinessProfile_publishable_check",
      sql`(${table.legalPagesPublishedAt} IS NULL OR ${table.contactEmail} IS NOT NULL) AND (${table.legalPagesLinkedAt} IS NULL OR ${table.legalPagesPublishedAt} IS NOT NULL)`,
    ),
  ],
)
