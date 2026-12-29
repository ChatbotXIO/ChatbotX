import { AsyncLocalStorage } from "node:async_hooks"
import {
  platformAiChargeRepository as charges,
  type PlatformAiChargeEvidence,
} from "@chatbotx.io/database/repositories"
import type { PlatformAiChargeModel } from "@chatbotx.io/database/types"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { logger } from "../logger"
import { userQuotaService } from "../user-quota/service"
import { announceAiCreditDebit } from "./credit-alert"
import { acquireOwnerSlot, SLOT_TTL_MS } from "./owner-slots"
import {
  costPicoToMicroUsd,
  costPicoUsd,
  milliCreditsToString,
  normalizePlatformUsage,
  type PlatformAiTokenUsage,
  toMilliCredits,
} from "./pricing"
import { referenceCost } from "./reference-cost"
import { AiPlatformError, type PlatformAiBilling } from "./types"

type Operation = {
  operationId: string
  feature: string
  jobId?: string
  conversationId?: string
  background?: boolean
  attempt?: number
}
type Execution = Operation & { next: number; calls: string[] }
const operations = new AsyncLocalStorage<Execution>()
const digest = (...ids: (string | number)[]) => sha256Hex(JSON.stringify(ids))

export async function withPlatformOperation<T>(
  operation: Operation,
  fn: () => Promise<T>,
): Promise<T> {
  const execution: Execution = { ...operation, next: 0, calls: [] }
  return await operations.run(execution, async () => {
    try {
      return await fn()
    } catch (error) {
      await recordPlatformBusinessOutcome("operationFailed")
      throw error
    }
  })
}

export async function recordPlatformBusinessOutcome(
  outcome:
    | "operationFailed"
    | "stored"
    | "notStored"
    | "sent"
    | "sendFailed"
    | "failed"
    | "completed",
) {
  const execution = operations.getStore()
  if (!execution) {
    return
  }
  const ids = execution.calls.splice(0)
  for (const callId of ids) {
    try {
      await charges.recordBusinessOutcome(callId, outcome)
    } catch {
      logger.warn(
        { callId, outcome },
        "Could not record AI Platform business outcome",
      )
    }
  }
}

export type PlatformCallResult = {
  /** Trusted provider adapter evidence only. Counters on errors alone are insufficient. */
  verifiedBillable?: boolean
  usage?: PlatformAiTokenUsage
  providerOutcome:
    | "completed"
    | "error"
    | "aborted"
    | "timeout"
    | "cancelled"
    | "interrupted"
    | "filtered"
    | "empty"
  finishReason?: string
  providerRequestId?: string
  responseModel?: string
  businessOutcome?: string
}
type Snapshot = Pick<
  PlatformAiChargeModel,
  | "callId"
  | "ownerId"
  | "workspaceId"
  | "tenantId"
  | "provider"
  | "model"
  | "providerModelId"
  | "pricing"
  | "free"
  | "markupBps"
  | "feature"
>
const idPattern = /^[a-zA-Z0-9_.:/-]{1,160}$/
const safeId = (value?: string) =>
  value && idPattern.test(value) && !value.startsWith("sk-") ? value : undefined
const leaseUntil = () => new Date(Date.now() + 2 * SLOT_TTL_MS)
const isOverflow = (error: unknown): boolean => {
  if (!error || typeof error !== "object") {
    return false
  }
  return (
    ("code" in error && error.code === "22003") ||
    ("cause" in error && error.cause !== error && isOverflow(error.cause))
  )
}

async function invalidate(ownerId: string, callId: string) {
  try {
    await userQuotaService.invalidate(ownerId)
  } catch {
    logger.warn(
      { ownerId, callId },
      "AI Platform debit committed but cache invalidation failed",
    )
  }
}

async function settle(
  snapshot: Snapshot,
  evidence: PlatformAiChargeEvidence,
  recovery?: Date,
) {
  const { callId, ownerId } = snapshot
  try {
    const result = await charges.settle(callId, evidence)
    if (result.balance) {
      const { remaining } = result.balance
      if (remaining.startsWith("-")) {
        const fields = {
          callId,
          ownerId,
          remaining,
          tenantId: snapshot.tenantId,
        }
        if (BigInt(remaining.split(".")[0]) <= -100n) {
          logger.error(fields, "AI Platform debt threshold reached")
        } else {
          logger.warn(fields, "AI Platform negative balance")
        }
      }
      announceAiCreditDebit({
        ownerId,
        workspaceId: snapshot.workspaceId,
        remaining,
        creditsCharged: evidence.creditsCharged,
      })
      await invalidate(ownerId, callId)
    }
    return
  } catch (error) {
    await reconcileSettlement(snapshot, evidence, isOverflow(error), recovery)
  }
}

// A lost ACK can mean either the debit or the evidence write committed.
// Re-read before each conditional write. Only the sweeper can retry the debit.
async function reconcileSettlement(
  snapshot: Snapshot,
  evidence: PlatformAiChargeEvidence,
  overflow: boolean,
  recovery?: Date,
) {
  const { callId, ownerId } = snapshot
  for (let attempt = 1; ; attempt++) {
    try {
      return await reconcileOnce(snapshot, evidence, overflow, recovery)
    } catch (error) {
      if (attempt >= 3) {
        throw error
      }
      logger.warn(
        { callId, ownerId, attempt },
        "AI Platform settlement status or evidence unavailable, retrying",
      )
      await new Promise((resolve) => setTimeout(resolve, attempt * 100))
    }
  }
}

async function reconcileOnce(
  { callId, ownerId }: Snapshot,
  evidence: PlatformAiChargeEvidence,
  overflow: boolean,
  recovery?: Date,
) {
  const row = await charges.findByCallId(callId)
  if (!row) {
    throw new Error("Missing AI Platform charge after settlement")
  }
  if (row.status === "settled") {
    if (!row.free) {
      await invalidate(ownerId, callId)
    }
    return
  }
  if (row.status !== "pending") {
    return
  }
  if (overflow || recovery) {
    const reason = overflow ? "numericOverflow" : "settlementFailed"
    if (recovery) {
      await charges.failExpired(
        callId,
        recovery,
        reason,
        evidence.creditsCharged,
      )
    } else {
      await charges.fail(callId, reason, evidence)
    }
    logger.error(
      { callId, ownerId, reason, expectedCredits: evidence.creditsCharged },
      "AI Platform debit failed",
    )
    return
  }
  // A previous evidence write may itself have lost its acknowledgment.
  if (
    row.evidenceCredits == null &&
    (await charges.saveEvidence(callId, evidence))
  ) {
    logger.warn(
      { callId, ownerId },
      "AI Platform settlement queued for recovery",
    )
  }
}

async function finish(snapshot: Snapshot, result: PlatformCallResult) {
  const { pricing, callId, provider, providerModelId, markupBps, free } =
    snapshot
  const { usage } = normalizePlatformUsage(result.usage)
  const { costPico, divisor, usageMissing } = costPicoUsd(pricing, usage)
  const evidence = {
    usage,
    responseModel: safeId(result.responseModel),
    providerRequestId: safeId(result.providerRequestId),
    providerOutcome: result.providerOutcome,
    finishReason: safeId(result.finishReason),
    businessOutcome: result.businessOutcome,
  }
  const fields = {
    callId,
    provider,
    providerModelId,
    feature: snapshot.feature,
    ownerId: snapshot.ownerId,
    tenantId: snapshot.tenantId,
  }
  const costMicroUsd = usageMissing
    ? null
    : costPicoToMicroUsd(costPico, divisor).toString()
  const amount = free ? 0n : toMilliCredits(costPico, markupBps, divisor)
  const zeroRate =
    (pricing.type === "embedding" && pricing.inputMicroUsdPer1M === 0) ||
    (pricing.type === "token" &&
      pricing.inputMicroUsdPer1M === 0 &&
      pricing.outputMicroUsdPer1M === 0) ||
    (pricing.type === "perMinute" && pricing.microUsdPerMinute === 0)
  const missing = usageMissing && !free && !zeroRate
  const billable =
    result.providerOutcome === "completed" ||
    (result.verifiedBillable === true && pricing.type !== "perCall")
  if (!billable || missing || amount >= 10n ** 20n) {
    const measurementFailure = missing ? "missingUsage" : "numericOverflow"
    const reason = billable ? measurementFailure : result.providerOutcome
    await charges.fail(callId, reason, {
      ...evidence,
      costMicroUsd: pricing.type === "perCall" ? null : costMicroUsd,
    })
    logger.warn(
      { ...fields, reason, usage },
      "AI Platform call ended without debit",
    )
    return
  }
  const creditsCharged = milliCreditsToString(amount)
  const reference =
    pricing.type === "token"
      ? referenceCost(provider, providerModelId, usage, new Date())
      : undefined
  logger.info(
    {
      ...fields,
      usage,
      creditsCharged,
      costMicroUsd,
      free,
      referencePicoUsd: reference?.toString(),
    },
    "AI Platform settlement requested",
  )
  await settle(snapshot, { ...evidence, costMicroUsd, creditsCharged })
}

type Slot = Awaited<ReturnType<typeof acquireOwnerSlot>>
function activeCall(
  snapshot: Snapshot,
  slot: Slot | undefined,
  signal: AbortSignal,
) {
  let terminal: Promise<void> | undefined
  let renewing = false
  const { callId } = snapshot
  const timer = setInterval(async () => {
    if (renewing || terminal) {
      return
    }
    renewing = true
    try {
      if (
        !(await charges.renew(callId, leaseUntil())) ||
        (slot && !(await slot.renew()))
      ) {
        logger.warn({ callId }, "AI Platform lease lost")
      }
    } catch {
      logger.error({ callId }, "AI Platform lease renewal failed")
    } finally {
      renewing = false
    }
  }, SLOT_TTL_MS / 3)
  timer.unref()
  const complete = (result: PlatformCallResult) => {
    terminal ??= finish(snapshot, result)
      .catch(() => {
        logger.error(
          {
            callId,
            usage: normalizePlatformUsage(result.usage).usage,
            providerOutcome: result.providerOutcome,
            ownerId: snapshot.ownerId,
            tenantId: snapshot.tenantId,
            provider: snapshot.provider,
            model: snapshot.model,
            feature: snapshot.feature,
          },
          "AI Platform settlement unconfirmed",
        )
      })
      .finally(async () => {
        clearInterval(timer)
        signal.removeEventListener("abort", abort)
        await slot?.release()
      })
    return terminal
  }
  const abort = () =>
    complete({
      providerOutcome:
        signal.reason?.name === "TimeoutError" ? "timeout" : "aborted",
    })
  signal.addEventListener("abort", abort, { once: true })
  if (signal.aborted) {
    abort()
  }
  return { callId, complete }
}

function forModel(
  billing: PlatformAiBilling,
  model: string,
  providerModelId: string,
  feature: string,
) {
  const fallback: Execution = {
    operationId: crypto.randomUUID(),
    feature,
    next: 0,
    calls: [],
  }
  return {
    async begin(signal: AbortSignal) {
      const pricing = billing.models.find(
        (entry) => entry.model === model,
      )?.pricing
      if (!pricing) {
        throw new AiPlatformError("configurationChanged")
      }
      const { ownerId, workspaceId, tenantId, free, markupBps, provider } =
        billing
      const op = operations.getStore() ?? fallback
      const stepIndex = op.next++
      const runId = await digest(
        tenantId,
        workspaceId,
        op.feature,
        op.operationId,
      )
      const attempt = op.attempt ?? 1
      const callId = await digest(runId, attempt, stepIndex)
      const snapshot = {
        callId,
        runId,
        stepIndex,
        attempt,
        ownerId,
        tenantId,
        workspaceId,
        provider,
        model,
        providerModelId,
        free,
        markupBps,
        pricing,
        // Keep operation identity for replay protection, but classify each
        // provider call by its own feature (one worker job can mix modalities).
        feature,
      }
      const fixedCredits =
        pricing.type === "perCall" && !free
          ? milliCreditsToString(
              toMilliCredits(
                costPicoUsd(pricing, undefined).costPico,
                markupBps,
              ),
            )
          : undefined
      const start = Date.now()
      let slot: Slot | undefined
      try {
        signal.throwIfAborted()
        if (!free) {
          slot = await acquireOwnerSlot(ownerId, op.background === true, signal)
        }
        signal.throwIfAborted()
        const admissionStart = Date.now()
        const status = await charges.begin({
          ...snapshot,
          keyOwnerId: billing.keyOwnerId ?? null,
          credentialId: billing.credentialId,
          credentialUpdatedAt: billing.credentialUpdatedAt,
          configuredModel:
            billing.modelEntries?.find((entry) => entry.model === model)
              ?.providerModel ?? model,

          jobId: op.jobId,
          conversationId: op.conversationId,
          fixedCredits,
          maxConcurrent: slot?.maxConcurrent,
          leaseUntil: leaseUntil(),
          retrySource: attempt > 1 ? "job" : undefined,
        })
        if (status !== "created") {
          if (status === "duplicate") {
            const previous = await charges.findByCallId(callId)
            logger.warn(
              { callId, status: previous?.status },
              "AI Platform replay suppressed",
            )
            throw new AiPlatformError("callReplayed")
          }
          throw new AiPlatformError(status === "busy" ? "platformBusy" : status)
        }
        // Pool waits and slow commit acknowledgments can outlive the slot.
        if (Date.now() - admissionStart >= 5000 || signal.aborted) {
          await charges.fail(
            callId,
            signal.aborted ? "aborted" : "admissionTimeout",
          )
          throw new AiPlatformError("platformBusy")
        }
        if (op !== fallback) {
          op.calls.push(callId)
        }
        logger.info(
          { callId, ownerId, tenantId, waitMs: Date.now() - start },
          "AI Platform dispatch authorized",
        )
        return activeCall(snapshot, slot, signal)
      } catch (error) {
        await slot?.release()
        logger.warn(
          {
            ownerId,
            tenantId,
            callId,
            waitMs: Date.now() - start,
            reason:
              error instanceof AiPlatformError ? error.reason : "unavailable",
          },
          "AI Platform dispatch blocked",
        )
        signal.throwIfAborted()
        if (error instanceof AiPlatformError) {
          // A settled call can itself have exhausted the balance. Do not
          // route its redelivery into a second model through the credit fallback.
          if (
            op.jobId &&
            error.reason === "creditsExhausted" &&
            !slot &&
            (await charges.findByCallId(callId))
          ) {
            throw new AiPlatformError("callReplayed")
          }
          throw error
        }
        throw new AiPlatformError("platformBusy")
      }
    },
  }
}

async function recoverExpired(now = new Date()) {
  const rows = await charges.listExpiredPending(now, 100)
  for (const row of rows) {
    try {
      if (row.evidenceCredits === null) {
        if (await charges.failExpired(row.callId, now, "evidenceUnavailable")) {
          logger.warn(
            { callId: row.callId, ownerId: row.ownerId },
            "Expired AI Platform call lacks billing evidence",
          )
        }
      } else {
        await settle(
          row,
          {
            creditsCharged: row.evidenceCredits,
            costMicroUsd: row.costMicroUsd,
            usage: row.usage ?? undefined,
            providerOutcome: row.providerOutcome ?? undefined,
            providerRequestId: row.providerRequestId ?? undefined,
            finishReason: row.finishReason ?? undefined,
            responseModel: row.responseModel ?? undefined,
            businessOutcome: row.businessOutcome ?? undefined,
          },
          now,
        )
      }
    } catch {
      logger.error(
        { callId: row.callId },
        "AI Platform recovery could not confirm settlement",
      )
    }
  }
  return { scanned: rows.length }
}
export const aiPlatformChargeService = {
  forModel,
  recoverExpired,
  purgeExpired: (now = new Date()) =>
    charges.deleteBefore({
      before: new Date(now.getTime() - 400 * 86_400_000),
      batchSize: 5000,
      maxBatches: 20,
    }),
}
