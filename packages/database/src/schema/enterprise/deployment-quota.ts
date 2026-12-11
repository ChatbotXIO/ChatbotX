import { bigint, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core"
import { timestampConfig } from "../../partials/shared"

/**
 * Usage of the enterprise license deployment pool: one singleton row
 * (`id = "deployment"`). It has no limit columns on purpose — limits come only
 * from the signed license token and are overlaid on read, so editing this row
 * (or its Redis cache) can never raise a limit.
 */
export const deploymentQuotaModel = pgTable("DeploymentQuota", {
  id: text().primaryKey(),
  createdAt: timestamp(timestampConfig).defaultNow().notNull(),
  updatedAt: timestamp(timestampConfig).defaultNow().notNull(),
  syncedAt: timestamp(timestampConfig).defaultNow().notNull(),
  workspacesUsed: integer().notNull().default(0),
  channelsUsed: integer().notNull().default(0),
  teamMembersUsed: integer().notNull().default(0),
  contactsUsed: integer().notNull().default(0),
  macUsed: integer().notNull().default(0),
  /** Lifetime total: can outgrow a 32-bit integer on a busy deployment. */
  botMessagesUsed: bigint({ mode: "number" }).notNull().default(0),
  monthlyBotMessagesUsed: integer().notNull().default(0),
  /** UTC month the period counters (MAC, monthly bot messages) belong to. */
  periodStart: timestamp(timestampConfig),
  periodEnd: timestamp(timestampConfig),
})
