import {
  and,
  db,
  desc,
  eq,
  isNull,
  lte,
  or,
  sql,
  type Transaction,
} from "../../client"
import {
  PLATFORM_AI_CALL_TIMEOUT_MS,
  type PlatformAiChargeStatus,
  type PlatformAiChargeUsage,
  type PlatformAiPricing,
  type PlatformAiProvider,
  platformAiChargeUsageSchema,
  platformAiConcurrencyLimit,
  platformAiPricingSchema,
  ROOT_TENANT_ID,
} from "../../partials"
import {
  platformAiChargeModel as charge,
  platformAiProviderModel as credential,
  platformAiModel as model,
  userQuotaModel as quota,
  tenantModel as tenant,
  workspaceModel as workspace,
} from "../../schema"
import type { PlatformAiChargeModel } from "../../types"
import {
  type AiCredits,
  aiCreditBalanceSql,
  userQuotaRepository,
} from "../user-quota"

export type PlatformAiChargeStart = {
  callId: string
  runId: string
  stepIndex?: number
  attempt?: number
  retrySource?: string
  jobId?: string
  conversationId?: string
  feature: string
  tenantId: string
  ownerId: string
  workspaceId: string
  keyOwnerId: string | null
  credentialId?: string
  credentialUpdatedAt?: Date
  configuredModel?: string
  free: boolean
  provider: PlatformAiProvider
  model: string
  providerModelId: string
  pricing: PlatformAiPricing
  markupBps: number
  fixedCredits?: string
  leaseUntil: Date
  maxConcurrent?: number
}
export type PlatformAiChargeStartResult =
  | "created"
  | "duplicate"
  | "busy"
  | "creditsExhausted"
  | "configurationChanged"
export type PlatformAiChargeEvidence = {
  creditsCharged: string
  costMicroUsd: string | null
  usage?: PlatformAiChargeUsage
  finishReason?: string
  providerRequestId?: string
  responseModel?: string
  providerOutcome?: string
  businessOutcome?: string
}
export type PlatformAiChargeFilter = {
  tenantId: string
  keyOwnerId?: string | null
  ownerId?: string
  workspaceId?: string
  callId?: string
  from?: string
  to?: string
  feature?: string
  provider?: PlatformAiProvider
  model?: string
  status?: PlatformAiChargeStatus
  free?: boolean
}
export type PlatformAiChargeCursor = { createdAt: string; callId: string }
export type PlatformAiChargeTotals = {
  calls: number
  creditsCharged: string
  costMicroUsd: string
  unknownCostCalls: number
}

const pending = (callId: string) =>
  and(eq(charge.callId, callId), eq(charge.status, "pending"))

// A worker can lose DB connectivity while its provider call is still alive.
// Allow the full request deadline and a minute for the final evidence write.
const pastProviderDeadline = (now: Date) =>
  lte(
    charge.createdAt,
    new Date(now.getTime() - PLATFORM_AI_CALL_TIMEOUT_MS - 60_000),
  )
function keyOwnerCondition(id?: string | null) {
  if (id === undefined) {
    return
  }
  return id === null ? isNull(charge.keyOwnerId) : eq(charge.keyOwnerId, id)
}
const tenantConditions = (f: PlatformAiChargeFilter) =>
  and(
    eq(charge.tenantId, f.tenantId),
    keyOwnerCondition(f.keyOwnerId),
    f.from === undefined
      ? undefined
      : sql`${charge.createdAt} >= (${f.from}::date::timestamp AT TIME ZONE 'UTC')`,
    f.to === undefined
      ? undefined
      : sql`${charge.createdAt} < ((${f.to}::date + 1)::timestamp AT TIME ZONE 'UTC')`,
    f.callId === undefined ? undefined : eq(charge.callId, f.callId),
    f.ownerId === undefined ? undefined : eq(charge.ownerId, f.ownerId),
    f.workspaceId === undefined
      ? undefined
      : eq(charge.workspaceId, f.workspaceId),
    f.provider === undefined ? undefined : eq(charge.provider, f.provider),
    f.model === undefined ? undefined : eq(charge.model, f.model),
    f.feature === undefined ? undefined : eq(charge.feature, f.feature),
    f.status === undefined ? undefined : eq(charge.status, f.status),
    f.free === undefined ? undefined : eq(charge.free, f.free),
  )

const creditAmount = /^\d{1,17}(\.\d{1,3})?$/
const costAmount = /^\d{1,38}$/

// Explicit whitelist: do not serialize provider response objects or grant secrets.
function evidenceColumns(evidence: Partial<PlatformAiChargeEvidence>) {
  if (
    evidence.creditsCharged !== undefined &&
    !creditAmount.test(evidence.creditsCharged)
  ) {
    throw new RangeError("Invalid platform AI charge")
  }
  if (
    evidence.costMicroUsd != null &&
    !costAmount.test(evidence.costMicroUsd)
  ) {
    throw new RangeError("Invalid platform AI cost")
  }
  return {
    usage:
      evidence.usage === undefined
        ? undefined
        : platformAiChargeUsageSchema.parse(evidence.usage),
    finishReason: evidence.finishReason,
    providerRequestId: evidence.providerRequestId,
    responseModel: evidence.responseModel,
    providerOutcome: evidence.providerOutcome,
    businessOutcome: evidence.businessOutcome,
    costMicroUsd: evidence.costMicroUsd,
    evidenceCredits: evidence.creditsCharged,
  }
}

// Reject stale owner, tenant, active key and price snapshots before dispatch.
// No key material is selected, even for reseller-owned workspaces.
async function currentGrant(tx: Transaction, input: PlatformAiChargeStart) {
  const { keyOwnerId } = input
  if (
    (input.tenantId === ROOT_TENANT_ID) !== (keyOwnerId === null) ||
    input.free !== (keyOwnerId === input.ownerId)
  ) {
    return false
  }
  const [row] = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .innerJoin(tenant, eq(workspace.tenantId, tenant.id))
    .innerJoin(
      credential,
      and(
        keyOwnerId === null
          ? isNull(credential.userId)
          : eq(credential.userId, keyOwnerId),
        eq(credential.provider, input.provider),
        eq(credential.isActive, true),
        input.credentialId ? eq(credential.id, input.credentialId) : undefined,
        input.credentialUpdatedAt
          ? sql`date_trunc('milliseconds',${credential.updatedAt}) = ${input.credentialUpdatedAt.toISOString()}::timestamptz`
          : undefined,
      ),
    )
    .innerJoin(
      model,
      and(
        keyOwnerId === null
          ? isNull(model.userId)
          : eq(model.userId, keyOwnerId),
        eq(model.provider, input.provider),
        eq(model.modelKey, input.model),
        eq(
          model.providerModelId,
          input.configuredModel ?? input.providerModelId,
        ),
        eq(model.isEnabled, true),
        eq(model.pricing, input.pricing),
      ),
    )
    .where(
      and(
        eq(workspace.id, input.workspaceId),
        eq(workspace.ownerId, input.ownerId),
        eq(workspace.tenantId, input.tenantId),
        eq(workspace.aiPlatformEnabled, true),
        keyOwnerId === null ? undefined : eq(tenant.ownerId, keyOwnerId),
        eq(tenant.aiCreditMarkupBps, input.markupBps),
      ),
    )
    .limit(1)
  return row !== undefined
}

class PlatformAiChargeRepository {
  /**
   * Short row lock fences admissions across workspaces even after Redis loses
   * a lease. Read pending in a second statement so READ COMMITTED observes the
   * previous lock holder's insert. No locks survive provider dispatch.
   */
  async begin(
    input: PlatformAiChargeStart,
  ): Promise<PlatformAiChargeStartResult> {
    if (
      input.fixedCredits !== undefined &&
      !creditAmount.test(input.fixedCredits)
    ) {
      throw new RangeError("Invalid fixed AI charge")
    }
    const pricing = platformAiPricingSchema.parse(input.pricing)
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '5s'`)
      let quotaId: string | undefined
      if (!input.free) {
        const { remaining: aiCreditsRemaining } = aiCreditBalanceSql()
        const [balance] = await tx
          .select({
            id: quota.id,
            remaining: sql<string>`${aiCreditsRemaining}::text`,
            eligible: sql<boolean>`${aiCreditsRemaining} > 0 AND ${aiCreditsRemaining} >= ${input.fixedCredits ?? "0"}::numeric`,
          })
          .from(quota)
          .where(eq(quota.userId, input.ownerId))
          .for("update")
        const [state] = await tx
          .select({
            active: sql<number>`count(*)::int`,
            blocked: sql<boolean>`bool_or(${charge.leaseUntil} <= clock_timestamp() OR ${charge.evidenceCredits} IS NOT NULL)`,
            replay: sql<boolean>`exists (select 1 from ${charge} where ${charge.callId} = ${input.callId})`,
          })
          .from(charge)
          .where(
            and(
              eq(charge.ownerId, input.ownerId),
              sql`${charge.status} = 'pending' AND NOT ${charge.free}`,
            ),
          )
        if (state?.replay) {
          return "duplicate"
        }
        if (!balance?.eligible) {
          return "creditsExhausted"
        }
        if (
          !state ||
          state.blocked ||
          state.active >= (input.maxConcurrent ?? 1) ||
          state.active >= platformAiConcurrencyLimit(balance.remaining)
        ) {
          return "busy"
        }
        quotaId = balance.id
      }
      if (!(await currentGrant(tx, input))) {
        return "configurationChanged"
      }
      const [row] = await tx
        .insert(charge)
        .values({
          callId: input.callId,
          runId: input.runId,
          stepIndex: input.stepIndex,
          attempt: input.attempt,
          retrySource: input.retrySource,
          jobId: input.jobId,
          conversationId: input.conversationId,
          feature: input.feature,
          tenantId: input.tenantId,
          ownerId: input.ownerId,
          workspaceId: input.workspaceId,
          keyOwnerId: input.keyOwnerId,
          quotaId,
          free: input.free,
          provider: input.provider,
          model: input.model,
          providerModelId: input.providerModelId,
          pricing,
          markupBps: input.markupBps,
          fixedCredits: input.fixedCredits,
          leaseUntil: input.leaseUntil,
        })
        .onConflictDoNothing({ target: charge.callId })
        .returning({ id: charge.callId })
      return row ? "created" : "duplicate"
    })
  }

  /** Only the winner of pending -> settled can debit the original quota. */
  async settle(
    callId: string,
    evidence: PlatformAiChargeEvidence,
  ): Promise<{ applied: boolean; balance?: AiCredits }> {
    const columns = evidenceColumns(evidence)
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .update(charge)
        .set({
          ...columns,
          creditsCharged: evidence.creditsCharged,
          status: "settled",
          completedAt: sql`clock_timestamp()`,
        })
        .where(
          and(
            pending(callId),
            or(
              isNull(charge.evidenceCredits),
              eq(charge.evidenceCredits, evidence.creditsCharged),
            ),
          ),
        )
        .returning({
          ownerId: charge.ownerId,
          quotaId: charge.quotaId,
          amount: charge.creditsCharged,
        })
      if (!row) {
        return { applied: false }
      }
      if (row.amount === "0.000") {
        return { applied: true }
      }
      if (!(row.amount && row.quotaId)) {
        throw new Error("Missing AI payer")
      }
      const balance = await userQuotaRepository.incrementAiCreditUsed(
        row.ownerId,
        row.amount,
        tx,
        row.quotaId,
      )
      if (!balance) {
        throw new Error("AI quota disappeared before debit")
      }
      return { applied: true, balance }
    })
  }

  /** Keep confirmed evidence durable for recovery, never overwrite a winner. */
  async saveEvidence(callId: string, evidence: PlatformAiChargeEvidence) {
    const result = await db
      .update(charge)
      .set(evidenceColumns(evidence))
      .where(and(pending(callId), isNull(charge.evidenceCredits)))
    return result.rowCount === 1
  }

  async fail(
    callId: string,
    reason: string,
    evidence: Partial<PlatformAiChargeEvidence> = {},
  ) {
    const result = await db
      .update(charge)
      .set({
        ...evidenceColumns(evidence),
        status: "failed",
        failureReason: reason,
        creditsCharged: "0.000",
        completedAt: sql`clock_timestamp()`,
      })
      .where(and(pending(callId), isNull(charge.evidenceCredits)))
    return result.rowCount === 1
  }

  async renew(callId: string, leaseUntil: Date) {
    const result = await db
      .update(charge)
      .set({
        leaseUntil: sql`greatest(${charge.leaseUntil}, ${leaseUntil.toISOString()}::timestamptz)`,
      })
      .where(pending(callId))
    return result.rowCount === 1
  }

  async recordBusinessOutcome(
    callId: string,
    businessOutcome: string,
  ): Promise<void> {
    await db
      .update(charge)
      .set({ businessOutcome })
      .where(and(eq(charge.callId, callId), isNull(charge.businessOutcome)))
  }

  async findByCallId(
    callId: string,
  ): Promise<PlatformAiChargeModel | undefined> {
    const [row] = await db
      .select()
      .from(charge)
      .where(eq(charge.callId, callId))
    return row
  }

  async listExpiredPending(now: Date, limit: number) {
    return await db
      .select()
      .from(charge)
      .where(
        and(
          sql`${charge.status} = 'pending'`,
          lte(charge.leaseUntil, now),
          or(
            sql`${charge.evidenceCredits} is not null`,
            pastProviderDeadline(now),
          ),
        ),
      )
      .orderBy(charge.leaseUntil, charge.callId)
      .limit(Math.min(500, Math.max(1, limit)))
  }

  // The observed evidence is part of the compare-and-set: a concurrent save
  // or renewal must cause a fresh recovery decision.
  async failExpired(
    callId: string,
    now: Date,
    reason: string,
    expectedCredits?: string | null,
  ) {
    const result = await db
      .update(charge)
      .set({
        status: "failed",
        failureReason: reason,
        creditsCharged: "0.000",
        completedAt: sql`clock_timestamp()`,
      })
      .where(
        and(
          pending(callId),
          lte(charge.leaseUntil, now),
          expectedCredits == null
            ? and(isNull(charge.evidenceCredits), pastProviderDeadline(now))
            : eq(charge.evidenceCredits, expectedCredits),
        ),
      )
    return result.rowCount === 1
  }

  async findForTenant(tenantId: string, callId: string) {
    const [row] = await db
      .select()
      .from(charge)
      .where(tenantConditions({ tenantId, callId }))
    return row
  }

  async listForTenant(
    filter: PlatformAiChargeFilter & {
      cursor?: PlatformAiChargeCursor
      limit: number
    },
  ) {
    const { cursor } = filter
    const limit = Math.max(1, Math.min(500, filter.limit))
    const rows = await db
      .select()
      .from(charge)
      .where(
        and(
          tenantConditions(filter),
          cursor === undefined
            ? undefined
            : sql`(${charge.createdAt}, ${charge.callId}) < (${cursor.createdAt}::timestamptz, ${cursor.callId})`,
        ),
      )
      .orderBy(desc(charge.createdAt), desc(charge.callId))
      .limit(limit + 1)
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return {
      rows: page,
      nextCursor:
        rows.length > limit && last
          ? { createdAt: last.createdAt.toISOString(), callId: last.callId }
          : undefined,
    }
  }

  async summarizeForTenant(
    filter: PlatformAiChargeFilter,
  ): Promise<PlatformAiChargeTotals> {
    const [total] = await db
      .select({
        calls:
          sql<number>`count(*) filter (where ${charge.status}='settled')`.mapWith(
            Number,
          ),
        creditsCharged: sql<string>`coalesce(sum(${charge.creditsCharged}),0.000)::text`,
        costMicroUsd: sql<string>`coalesce(sum(${charge.costMicroUsd}),0)::text`,
        unknownCostCalls:
          sql<number>`count(*) filter (where ${charge.costMicroUsd} is null)`.mapWith(
            Number,
          ),
      })
      .from(charge)
      .where(tenantConditions(filter))
    return (
      total ?? {
        calls: 0,
        creditsCharged: "0.000",
        costMicroUsd: "0",
        unknownCostCalls: 0,
      }
    )
  }

  /** Materialize a bounded batch once. Pending rows have no completion time. */
  async deleteBefore({
    before,
    batchSize,
    maxBatches,
  }: {
    before: Date
    batchSize: number
    maxBatches: number
  }) {
    let batches = 0
    let deleted = 0
    while (batches < maxBatches) {
      const result = await db.execute<Record<string, unknown>>(sql`
        WITH batch AS MATERIALIZED (
          SELECT ctid FROM ${charge}
          WHERE ${charge.completedAt} < ${before.toISOString()}::timestamptz
          ORDER BY ${charge.completedAt}
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM ${charge} USING batch WHERE ${charge}.ctid = batch.ctid
      `)
      batches++
      const count = (Array.isArray(result) ? result[0] : result)?.rowCount ?? 0
      deleted += count
      if (count < batchSize) {
        return { deleted, batches, done: true }
      }
    }
    return { deleted, batches, done: false }
  }
}
export const platformAiChargeRepository = new PlatformAiChargeRepository()
