import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { CredentialEncrypted } from "../partials/credential"
import {
  type AiPlatformCredentialKind,
  type AiPlatformCredentialProvider,
  aiPlatformCredentialKinds,
  aiPlatformCredentialProviders,
} from "../partials/platform-ai-credential"
import { bigintAsString, sharedColumns } from "../partials/shared"
import { userModel } from "./auth-user"

export const platformAiCredentialKind = pgEnum(
  "PlatformAiCredentialKind",
  aiPlatformCredentialKinds.options as [
    AiPlatformCredentialKind,
    ...AiPlatformCredentialKind[],
  ],
)

export const platformAiCredentialProvider = pgEnum(
  "PlatformAiCredentialProvider",
  aiPlatformCredentialProviders.options as [
    AiPlatformCredentialProvider,
    ...AiPlatformCredentialProvider[],
  ],
)

/**
 * Shared AI provider key for AI Agent (`kind = "agent"`) or AI Router
 * (`kind = "router"`). `userId IS NULL` is the platform key (Phase 1);
 * `userId IS NOT NULL` is a reseller-owned key: the only key that serves the
 * workspaces of that reseller's tenant (never falls back to the platform key).
 * `secret` is AES-GCM over `{ apiKey }` only; `enabled` stays in a clear
 * column so it never needs a decrypt.
 */
export const platformAiCredentialModel = pgTable(
  "PlatformAiCredential",
  {
    ...sharedColumns,
    userId: bigintAsString().references(() => userModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    kind: platformAiCredentialKind().notNull(),
    provider: platformAiCredentialProvider().notNull(),
    enabled: boolean().notNull().default(false),
    secret: jsonb().$type<CredentialEncrypted>().notNull(),
  },
  (table) => [
    uniqueIndex("PlatformAiCredential_platform_kind_provider_key")
      .on(table.kind, table.provider)
      .where(sql`${table.userId} IS NULL`),
    uniqueIndex("PlatformAiCredential_user_kind_provider_key")
      .on(table.userId, table.kind, table.provider)
      .where(sql`${table.userId} IS NOT NULL`),
    index("PlatformAiCredential_userId_idx").using(
      "btree",
      table.userId.asc().nullsLast(),
    ),
    check(
      "PlatformAiCredential_kind_provider_check",
      sql`(${table.kind} = 'agent' AND ${table.provider} IN ('openai', 'gemini', 'claude', 'deepseek', 'muse')) OR (${table.kind} = 'router' AND ${table.provider} = 'typesafe')`,
    ),
  ],
)
