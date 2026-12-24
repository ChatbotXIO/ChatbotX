import {
  bigint,
  date,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import { bigintAsString, timestampConfig } from "../partials/shared"

/**
 * Daily rollup of AI Platform usage, one row per (day, tenant, owner,
 * workspace, provider, model), added to with `INSERT … ON CONFLICT DO UPDATE
 * SET x = x + excluded.x`.
 *
 * A retained billing ledger: no foreign keys, and it stays after its
 * workspace is purged (`retainedBilling` in `workspace-purge/tables.ts`). Rows
 * older than 400 days are deleted by a scheduled job.
 *
 * `costMicroUsd` is the provider cost price (so admins and resellers see their
 * margin); `creditsCharged` is what the owner was charged, in credits, the
 * same unit as `UserQuota.aiCreditUsed` (0 when the owner holds the key).
 */
export const platformAiUsageDailyModel = pgTable(
  "PlatformAiUsageDaily",
  {
    day: date({ mode: "string" }).notNull(),
    tenantId: bigintAsString().notNull(),
    ownerId: bigintAsString().notNull(),
    workspaceId: bigintAsString().notNull(),
    provider: text().notNull(),
    modelKey: text().notNull(),
    calls: integer().notNull().default(0),
    inputTokens: bigint({ mode: "number" }).notNull().default(0),
    outputTokens: bigint({ mode: "number" }).notNull().default(0),
    audioDurationMs: bigint({ mode: "number" }).notNull().default(0),
    costMicroUsd: bigint({ mode: "number" }).notNull().default(0),
    creditsCharged: numeric({ precision: 20, scale: 3, mode: "string" })
      .notNull()
      .default("0"),
    createdAt: timestamp(timestampConfig).defaultNow().notNull(),
    updatedAt: timestamp(timestampConfig).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "PlatformAiUsageDaily_pkey",
      columns: [
        table.day,
        table.tenantId,
        table.ownerId,
        table.workspaceId,
        table.provider,
        table.modelKey,
      ],
    }),
    index("PlatformAiUsageDaily_tenantId_day_idx").on(
      table.tenantId,
      table.day,
    ),
    index("PlatformAiUsageDaily_ownerId_day_idx").on(table.ownerId, table.day),
  ],
)
