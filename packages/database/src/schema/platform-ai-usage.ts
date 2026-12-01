import {
  bigint,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import type { PlatformAiCapability } from "../partials/platform-ai-policy"
import { bigintAsString, timestampConfig } from "../partials/shared"

/** `platform` = pool + row (ChatbotX key); `subAccountOnly` = row only. */
export type PlatformAiUsageChargeMode = "platform" | "subAccountOnly"

/**
 * Daily breakdown of the AI surcharge charged on platform keys, per
 * (day, owner, credential, mode, provider, model, capability). Counts are
 * accumulated in Redis and flushed by `flushPlatformAiUsage` (best effort: a
 * crash can drop or double a minute of counts; the authoritative quota stays
 * on `UserQuota`). No per-request rows. No FK (`retainedBilling`).
 */
export const platformAiUsageDailyModel = pgTable(
  "PlatformAiUsageDaily",
  {
    day: date({ mode: "string" }).notNull(),
    ownerId: bigintAsString().notNull(),
    credentialId: bigintAsString().notNull(),
    chargeMode: text().$type<PlatformAiUsageChargeMode>().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    capability: text().$type<PlatformAiCapability>().notNull(),
    chargedRequests: integer().notNull().default(0),
    releasedRequests: integer().notNull().default(0),
    unknownRequests: integer().notNull().default(0),
    deductionTotal: bigint({ mode: "number" }).notNull().default(0),
    createdAt: timestamp(timestampConfig).defaultNow().notNull(),
    updatedAt: timestamp(timestampConfig).defaultNow().notNull(),
  },
  (table) => [
    // Natural key, written only by the flush upsert.
    primaryKey({
      name: "PlatformAiUsageDaily_pkey",
      columns: [
        table.day,
        table.ownerId,
        table.credentialId,
        table.chargeMode,
        table.provider,
        table.model,
        table.capability,
      ],
    }),
    index("PlatformAiUsageDaily_ownerId_day_idx").on(table.ownerId, table.day),
  ],
)
