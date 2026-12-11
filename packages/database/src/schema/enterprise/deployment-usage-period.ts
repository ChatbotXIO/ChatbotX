import {
  bigint,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import { timestampConfig } from "../../partials/shared"

/**
 * Reported usage of one enterprise license for one UTC month, recorded by the
 * deployment-quota sync and sent to the vendor with each license refresh.
 * Figures only ever rise (`GREATEST` on upsert). "Reported usage", not a
 * billing ledger: it comes from the customer's own deployment. Rows are never
 * deleted (about 12 per license per year).
 */
export const deploymentUsagePeriodModel = pgTable(
  "DeploymentUsagePeriod",
  {
    licenseId: text().notNull(),
    periodStart: timestamp(timestampConfig).notNull(),
    periodEnd: timestamp(timestampConfig).notNull(),
    createdAt: timestamp(timestampConfig).defaultNow().notNull(),
    updatedAt: timestamp(timestampConfig).defaultNow().notNull(),
    /** Last time a sync raised or confirmed this row. */
    observedAt: timestamp(timestampConfig).defaultNow().notNull(),
    workspacesPeak: integer().notNull().default(0),
    channelsPeak: integer().notNull().default(0),
    teamMembersPeak: integer().notNull().default(0),
    macUsed: integer().notNull().default(0),
    monthlyBotMessagesUsed: integer().notNull().default(0),
    /** Lifetime bot-message total at the last sync of the month. */
    botMessagesUsed: bigint({ mode: "number" }).notNull().default(0),
  },
  (table) => [
    primaryKey({
      name: "DeploymentUsagePeriod_pkey",
      columns: [table.licenseId, table.periodStart],
    }),
  ],
)
