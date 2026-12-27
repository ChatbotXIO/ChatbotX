import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import {
  type PlatformAiChargeStatus,
  type PlatformAiChargeUsage,
  type PlatformAiPricing,
  type PlatformAiProvider,
  platformAiChargeStatuses,
} from "../partials/platform-ai"
import { bigintAsString, timestampConfig } from "../partials/shared"

export const platformAiChargeStatus = pgEnum(
  "platformAiChargeStatus",
  platformAiChargeStatuses.options as [
    PlatformAiChargeStatus,
    ...PlatformAiChargeStatus[],
  ],
)

/**
 * Immutable payer/price snapshot per provider attempt. Identifiers deliberately
 * survive deletion of the workspace, quota, tenant and model (retainedBilling).
 * The caller supplies the stable callId before dispatch. Millisecond precision
 * makes the (createdAt, callId) cursor lossless through JS Date.
 */
export const platformAiChargeModel = pgTable(
  "PlatformAiCharge",
  {
    callId: text().primaryKey(),
    runId: text().notNull(),
    stepIndex: integer().notNull().default(0),
    attempt: integer().notNull().default(1),
    retrySource: text(),
    jobId: text(),
    conversationId: bigintAsString(),
    feature: text().notNull(),
    tenantId: bigintAsString().notNull(),
    workspaceId: bigintAsString().notNull(),
    ownerId: bigintAsString().notNull(),
    keyOwnerId: bigintAsString(),
    quotaId: bigintAsString(),
    free: boolean().notNull(),
    provider: text().$type<PlatformAiProvider>().notNull(),
    model: text().notNull(),
    providerModelId: text().notNull(),
    pricing: jsonb().$type<PlatformAiPricing>().notNull(),
    markupBps: integer().notNull(),
    fixedCredits: numeric({ precision: 20, scale: 3, mode: "string" }),
    status: platformAiChargeStatus().notNull().default("pending"),
    providerRequestId: text(),
    responseModel: text(),
    finishReason: text(),
    providerOutcome: text(),
    businessOutcome: text(),
    failureReason: text(),
    usage: jsonb().$type<PlatformAiChargeUsage>(),
    costMicroUsd: numeric({ precision: 38, scale: 0, mode: "string" }),
    creditsCharged: numeric({ precision: 20, scale: 3, mode: "string" }),
    evidenceCredits: numeric({ precision: 20, scale: 3, mode: "string" }),
    leaseUntil: timestamp(timestampConfig).notNull(),
    createdAt: timestamp({ precision: 3, withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp(timestampConfig)
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`CURRENT_TIMESTAMP`),
    completedAt: timestamp(timestampConfig),
  },
  (t) => [
    index("PlatformAiCharge_tenant_page_idx").on(
      t.tenantId,
      t.createdAt,
      t.callId,
    ),
    index("PlatformAiCharge_owner_page_idx").on(
      t.tenantId,
      t.ownerId,
      t.createdAt,
      t.callId,
    ),
    index("PlatformAiCharge_workspace_page_idx").on(
      t.workspaceId,
      t.createdAt,
      t.callId,
    ),
    index("PlatformAiCharge_owner_pending_idx")
      .on(t.ownerId)
      .where(sql`${t.status} = 'pending' AND NOT ${t.free}`),
    index("PlatformAiCharge_recovery_idx")
      .on(t.leaseUntil)
      .where(sql`${t.status} = 'pending'`),
    index("PlatformAiCharge_retention_idx")
      .on(t.completedAt)
      .where(sql`${t.completedAt} IS NOT NULL`),
    check(
      "PlatformAiCharge_payer_check",
      sql`${t.free} = (${t.keyOwnerId} IS NOT NULL AND ${t.ownerId} = ${t.keyOwnerId}) AND (${t.free} OR ${t.quotaId} IS NOT NULL)`,
    ),
    check(
      "PlatformAiCharge_accounting_check",
      sql`
    (${t.status} = 'pending' AND ${t.completedAt} IS NULL AND ${t.creditsCharged} IS NULL)
    OR (${t.status} <> 'pending' AND ${t.completedAt} IS NOT NULL AND ${t.creditsCharged} IS NOT NULL
      AND ${t.creditsCharged} >= 0 AND (${t.creditsCharged} = 0 OR (${t.status} = 'settled' AND NOT ${t.free})))`,
    ),
  ],
)
