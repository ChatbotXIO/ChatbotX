import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type PlatformAiCapability,
  type PlatformAiPricing,
  type PlatformAiProvider,
  platformAiProviders,
} from "../partials/platform-ai"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"

/**
 * One model an AI Platform owner offers for a provider. Owner `userId IS NULL`
 * = ChatbotX (root tenant); otherwise the reseller. The list starts empty: the
 * admin adds models by hand or from the suggestions in code.
 *
 * - `modelKey` is the id flow steps and usage rows
 *   refer to. It never changes after creation.
 * - `providerModelId` is the key sent to the provider and `name` the label shown;
 *   both are editable.
 * - `position` orders the list, and the first enabled model of a capability is
 *   its default unless the admin picked another (`defaultModels`).
 * - `suggestedDefaultFor`: capabilities this entry was suggested as default
 *   for; the first time it is enabled it becomes that capability's default.
 * - `deletedAt` is a soft delete: usage rows keep the model's name, and adding
 *   the same id again restores the row.
 */
export const platformAiModel = pgTable(
  "PlatformAiModel",
  {
    ...sharedColumns,
    userId: bigintAsString().references(() => userModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    provider: text().$type<PlatformAiProvider>().notNull(),
    modelKey: text().notNull(),
    name: text().notNull(),
    providerModelId: text().notNull(),
    capabilities: jsonb()
      .$type<PlatformAiCapability[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    suggestedDefaultFor: jsonb()
      .$type<PlatformAiCapability[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    isEnabled: boolean().notNull().default(false),
    // Retain a complete price when disabled. An unpriced model cannot run.
    pricing: jsonb().$type<PlatformAiPricing>(),
    position: integer().notNull().default(0),
    retirementDate: date({ mode: "string" }),
    deletedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("PlatformAiModel_platform_provider_modelKey_key")
      .on(table.provider, table.modelKey)
      .where(sql`${table.userId} IS NULL`),
    uniqueIndex("PlatformAiModel_user_provider_modelKey_key")
      .on(table.userId, table.provider, table.modelKey)
      .where(sql`${table.userId} IS NOT NULL`),
    index("PlatformAiModel_userId_provider_position_idx").on(
      table.userId,
      table.provider,
      table.position,
    ),
    check(
      "PlatformAiModel_enabled_pricing_check",
      sql`NOT ${table.isEnabled} OR (${table.pricing} IS NOT NULL AND jsonb_typeof(${table.pricing}) = 'object' AND ${table.deletedAt} IS NULL)`,
    ),
    check(
      "PlatformAiModel_provider_check",
      sql`${table.provider} IN (${sql.raw(
        platformAiProviders.options
          .map((provider) => `'${provider}'`)
          .join(", "),
      )})`,
    ),
  ],
)
