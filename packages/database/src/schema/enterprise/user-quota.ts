import { sql } from "drizzle-orm"
import {
  boolean,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../../partials/shared"
import { userModel } from "../auth-user"

export const userQuotaModel = pgTable(
  "UserQuota",
  {
    ...sharedColumns,
    userId: bigintAsString()
      .notNull()
      .unique()
      .references(() => userModel.id, { onDelete: "cascade" }),
    contactsLimit: integer(),
    contactsUsed: integer().notNull().default(0),
    workspacesLimit: integer(),
    workspacesUsed: integer().notNull().default(0),
    channelsLimit: integer(),
    channelsUsed: integer().notNull().default(0),
    teamMembersLimit: integer(),
    teamMembersUsed: integer().notNull().default(0),
    // End-customer users provisioned in a reseller tenant. Null is unlimited
    // for backwards compatibility with plans created before this field.
    subAccountsLimit: integer(),
    subAccountsUsed: integer().notNull().default(0),
    macLimit: integer(),
    macUsed: integer().notNull().default(0),
    botMessagesLimit: integer(),
    botMessagesUsed: integer().notNull().default(0),
    monthlyBotMessagesLimit: integer(),
    monthlyBotMessagesUsed: integer().notNull().default(0),
    // Start of the usage month that `macUsed`, `monthlyBotMessagesUsed` AND
    // `monthlyAiCreditsUsed` belong to (see `usageMonth` in analytics); `WorkspaceMac` rows are keyed
    // on it too. A DB column, not only the Redis live-hash stamp: losing it must
    // not skip or repeat a reset. null = never stamped yet.
    monthlyBotMessagesPeriodStart: timestamp(timestampConfig),
    // Enterprise-owned lifetime bot-message credit total, mirrored from the
    // platform-db `TopUpGrant` ledger by `publishEntitlements`. Exists ONLY so the
    // credit survives every one of `publishEntitlements`' from-scratch recomputes
    // of `botMessagesLimit` (18 call sites) — enforcement never reads this column
    // directly, it only reads the already-inflated `botMessagesLimit`. Purely
    // auditable/display state, not a second source of truth.
    botMessagesTopUpGranted: integer().notNull().default(0),
    // Lifetime platform AI credit pool, in credits (6 decimal places). Credits are
    // currency-agnostic: top-ups in any currency convert to credits elsewhere.
    // 0 means "no credit" (never null). Add increments in SQL (`col + x`), never
    // read-modify-write in JS.
    // Writer: enterprise `publishEntitlements` ONLY (`aiCreditPlanGranted` +
    // lifetime `aiCredit` grants). OSS must never write this column.
    aiCreditLimit: numeric({ precision: 23, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    // AI credit consumed, in credits (6 decimal places). Writer: OSS only
    // (atomic SQL increment of the managed-key usage converted to credits at the
    // rate enterprise publishes); enterprise never writes this column.
    aiCreditUsed: numeric({ precision: 23, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    // The plan's lifetime share of `aiCreditLimit`, in credits. Writer: enterprise
    // `publishEntitlements` ONLY; OSS never writes it or enforces on it.
    aiCreditPlanGranted: numeric({ precision: 23, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    // Billing publishes the monthly allowance (the plan's monthly credit +
    // unexpired period grants). Managed AI calls debit it first, atomically at
    // settlement; `resetUsageMonth` restarts the used counter each usage month.
    monthlyAiCreditsLimit: numeric({ precision: 23, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    monthlyAiCreditsUsed: numeric({ precision: 23, scale: 6, mode: "number" })
      .notNull()
      .default(0),
    // The plan's own share of `monthlyAiCreditsLimit` as last published.
    // Writer: enterprise `publishEntitlements` ONLY.
    monthlyAiCreditPlanGranted: numeric({
      precision: 23,
      scale: 6,
      mode: "number",
    })
      .notNull()
      .default(0),
    // Plan usage billing moved out of `monthlyAiCreditsUsed` this usage month
    // because a lowered plan no longer covers it; moved back if the plan is
    // raised again. Writer: enterprise `publishEntitlements`; OSS only zeroes it
    // in `resetUsageMonth`.
    monthlyAiCreditPlanOverUsed: numeric({
      precision: 23,
      scale: 6,
      mode: "number",
    })
      .notNull()
      .default(0),
    whiteLabel: boolean().notNull().default(false),
    ssoSaml: boolean().notNull().default(false),
    saasMode: boolean().notNull().default(false),
    // Whether this reseller's plan may sell AI credit and configure AI Platform (enterprise `aiResale`
    // plan flag; root-tenant users only). Writer: enterprise
    // `publishEntitlements` ONLY; the OSS AI screen reads it.
    aiResale: boolean().notNull().default(false),
    customAppCredentials: boolean().notNull().default(false),
    // Plan identity. Cloud sign-up stamps an initial OSS trial row; the enterprise
    // billing layer (publishEntitlements) remains authoritative and overwrites it.
    // null = free tier / not yet synced.
    planName: text(),
    planStatus: text(),
    // Enterprise-owned trial selection. null means fall back to the scoped
    // effective default plan; OSS quota enforcement ignores this column.
    selectedTrialPlanId: bigintAsString(),
    periodStart: timestamp(timestampConfig),
    periodEnd: timestamp(timestampConfig),
    channelsTornDownAt: timestamp(timestampConfig),
    syncedAt: timestamp(timestampConfig).notNull().defaultNow(),
  },
  (table) => [
    index("UserQuota_channelsTornDownAt_idx").on(table.channelsTornDownAt),
    index("UserQuota_due_expired_trial_idx")
      .on(table.userId)
      .where(sql`"channelsTornDownAt" IS NULL AND "planStatus" = 'trial'`),
  ],
)
