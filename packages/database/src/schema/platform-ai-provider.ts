import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { CredentialEncrypted } from "../partials/credential"
import {
  type PlatformAiDefaultModels,
  type PlatformAiProvider,
  platformAiProviders,
} from "../partials/platform-ai"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { userModel } from "./auth-user"

/**
 * One AI Platform key per (owner, provider). Owner `userId IS NULL` = ChatbotX
 * (root tenant); otherwise the reseller who owns a tenant. At most one row per
 * owner is `isActive`: that provider serves every AI Platform call of the
 * owner's tenant. Prices and enablement live on PlatformAiModel.
 * `secret` is `{ apiKey }` encrypted with the AAD
 * of `platformAiCredentialAadFor`; NULL until the key is saved (a row with no
 * key is never active).
 */
export const platformAiProviderModel = pgTable(
  "PlatformAiProvider",
  {
    ...sharedColumns,
    userId: bigintAsString().references(() => userModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    provider: text().$type<PlatformAiProvider>().notNull(),
    // NULL = prices saved before a key (the admin may set prices first).
    secret: jsonb().$type<CredentialEncrypted>(),
    isActive: boolean().notNull().default(false),
    // The admin's chosen default model per capability. Missing or no longer
    // enabled = the first enabled model in catalog order.
    defaultModels: jsonb()
      .$type<PlatformAiDefaultModels>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (table) => [
    check(
      "PlatformAiProvider_active_secret_check",
      sql`NOT ${table.isActive} OR ${table.secret} IS NOT NULL`,
    ),
    // One key per provider for ChatbotX, one per (reseller, provider).
    uniqueIndex("PlatformAiProvider_platform_provider_key")
      .on(table.provider)
      .where(sql`${table.userId} IS NULL`),
    uniqueIndex("PlatformAiProvider_user_provider_key")
      .on(table.userId, table.provider)
      .where(sql`${table.userId} IS NOT NULL`),
    // At most one active provider per owner.
    uniqueIndex("PlatformAiProvider_platform_active_key")
      .on(table.isActive)
      .where(sql`${table.userId} IS NULL AND ${table.isActive}`),
    uniqueIndex("PlatformAiProvider_user_active_key")
      .on(table.userId)
      .where(sql`${table.userId} IS NOT NULL AND ${table.isActive}`),
    index("PlatformAiProvider_userId_idx").on(table.userId),
    check(
      "PlatformAiProvider_provider_check",
      sql`${table.provider} IN (${sql.raw(
        platformAiProviders.options
          .map((provider) => `'${provider}'`)
          .join(", "),
      )})`,
    ),
  ],
)
