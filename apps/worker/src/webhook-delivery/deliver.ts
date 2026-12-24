import {
  webhookDeliveryService,
  webhookMessageId,
  webhookService,
} from "@chatbotx.io/business"
import { checkSsrfSafety } from "@chatbotx.io/business/net/ssrf-guard"
import {
  type WebhookForDelivery,
  webhookSigningSecretService,
} from "@chatbotx.io/business/webhook/signing-secret"
import type {
  WebhookDeliveryScope,
  WebhookDeliverySettlement,
} from "@chatbotx.io/database/repositories"
import type { WebhookDeliveryModel } from "@chatbotx.io/database/types"
import {
  enqueueWebhookBusyDrain,
  enqueueWebhookDeliveries,
  enqueueWebhookDrain,
  enqueueWebhookResume,
  type WebhookDeliveryJobRef,
  type WebhookDrainCursor,
} from "@chatbotx.io/worker-config"
import { env } from "../env"
import { isBlockedWorkspace } from "../lib/is-blocked-workspace"
import { logger } from "../lib/logger"
import { postWebhook, signedWebhookHeaders } from "../webhook/signed-post"
import {
  clearBreakerTrip,
  recordDeliveryFailure,
  recordDeliverySuccess,
} from "./breaker"
import { markWebhookBusy, wakeNextWhenBusy } from "./busy"
import { MAX_CLOCK_SKEW_MS } from "./clock-skew"
import { DELIVERY_LEASE_SECONDS } from "./lease"
import {
  classifyResponse,
  classifyTransportError,
  type DeliveryOutcome,
  toFailureSettlement,
} from "./outcome"
import { acquireDeliveryPermit } from "./permits"

/** Lease left over after the request ends, for settling the row. */
const SETTLE_MARGIN_MS = 2000
/** A row that cannot be sent within its lease is pushed back this long, without spending the attempt. */
const LEASE_SHORT_DEFER_MS = 5000

/** Why the row must not be sent now (drop it, or push it back); `undefined` when it can go. */
const holdSettlement = (
  webhook: WebhookForDelivery,
  now: Date,
): WebhookDeliverySettlement | undefined => {
  if (webhook.disabledAt || !webhook.active) {
    return { outcome: "skipped", lastError: "The webhook is disabled" }
  }
  if (webhook.pausedUntil && webhook.pausedUntil > now) {
    return { outcome: "deferred", nextAttemptAt: webhook.pausedUntil }
  }
}

const send = async (
  webhook: WebhookForDelivery,
  delivery: WebhookDeliveryModel,
  claimStartedAt: number,
): Promise<DeliveryOutcome | "leaseTooShort"> => {
  const safety = await checkSsrfSafety(webhook.url)
  if (safety.unsafe) {
    return safety.reason === "lookupFailed"
      ? {
          kind: "retry",
          status: null,
          retryAfterSeconds: null,
          error: "Could not look up the endpoint's address",
        }
      : {
          kind: "failed",
          status: null,
          error: "The endpoint address is not public",
        }
  }
  // The address lookup ate into the lease: never start a request that could outlive it.
  // Measured on this worker's clock (the claim started no later than the lease), not the database's.
  const leaseLeftMs =
    claimStartedAt +
    DELIVERY_LEASE_SECONDS * 1000 -
    Date.now() -
    SETTLE_MARGIN_MS
  if (leaseLeftMs < env.WEBHOOK_DELIVERY_TIMEOUT_MS) {
    return "leaseTooShort"
  }
  const body = JSON.stringify(delivery.payload)
  const headers = await signedWebhookHeaders({
    body,
    // Stable per event and endpoint (not the row id), so a retry or a resend is a repeat to the receiver.
    id: webhookMessageId(delivery.eventId, delivery.webhookId),
    secrets: webhook.secrets,
  })
  try {
    const { status, retryAfterSeconds } = await postWebhook({
      addresses: safety.resolvedIps,
      body,
      connectTimeoutMs: env.WEBHOOK_DELIVERY_CONNECT_TIMEOUT_MS,
      headers,
      timeoutMs: env.WEBHOOK_DELIVERY_TIMEOUT_MS,
      url: webhook.url,
    })
    return classifyResponse(status, retryAfterSeconds)
  } catch (err) {
    return classifyTransportError(err)
  }
}

/** Wakes the rest of the waiting rows after a probe delivery succeeded (best effort: the sweeper is the net). */
const startDrain = async (
  webhook: Pick<WebhookForDelivery, "id" | "workspaceId">,
  after: WebhookDrainCursor,
): Promise<void> => {
  try {
    await enqueueWebhookDrain({
      after,
      webhookId: webhook.id,
      workspaceId: webhook.workspaceId,
    })
  } catch (err) {
    logger.warn(
      { err, webhookId: webhook.id },
      "Could not schedule the drain of a resumed webhook; the sweeper will wake its rows",
    )
  }
}

/**
 * Pauses the webhook and schedules the one job that probes it when the pause
 * ends. The rows it holds are not scheduled one by one: they wait for it.
 */
const pauseWebhook = async (
  webhook: Pick<WebhookForDelivery, "id" | "workspaceId">,
): Promise<void> => {
  const pausedUntil = new Date(
    Date.now() + env.WEBHOOK_DELIVERY_BREAKER_PAUSE_SECONDS * 1000,
  )
  try {
    await webhookService.pauseUntil({
      id: webhook.id,
      workspaceId: webhook.workspaceId,
      pausedUntil,
    })
  } catch (err) {
    // Not paused after all: failures must count again, not be absorbed as stragglers.
    await clearBreakerTrip(webhook.id)
    throw err
  }
  logger.warn({ webhookId: webhook.id }, "Webhook paused by the breaker")
  try {
    await enqueueWebhookResume({
      pausedUntil,
      webhookId: webhook.id,
      workspaceId: webhook.workspaceId,
    })
  } catch (err) {
    logger.warn(
      { err, webhookId: webhook.id },
      "Could not schedule the end of a webhook pause; the sweeper will wake its rows",
    )
  }
}

/** What the outcome means for the webhook itself, after the row is settled. */
const updateWebhookHealth = async (
  outcome: DeliveryOutcome,
  webhook: Pick<WebhookForDelivery, "id" | "workspaceId">,
): Promise<void> => {
  if (outcome.kind === "succeeded") {
    const drainAfter = await recordDeliverySuccess(webhook.id)
    if (drainAfter) {
      await startDrain(webhook, drainAfter)
    }
    return
  }
  if (outcome.kind === "failed" && outcome.isGone) {
    await webhookService.disable({
      id: webhook.id,
      workspaceId: webhook.workspaceId,
      reason: outcome.error,
    })
    return
  }
  if (await recordDeliveryFailure(webhook.id)) {
    await pauseWebhook(webhook)
  }
}

type Settle = (
  settlement: WebhookDeliverySettlement,
  options?: { wakeWhenDue: boolean },
) => Promise<boolean>

const PREPARE_ERROR = "Internal error preparing the delivery"

const logLostClaim = (job: WebhookDeliveryJobRef): void => {
  logger.warn(
    { deliveryId: job.id, webhookId: job.webhookId },
    "Webhook delivery lost its claim; the outcome was dropped",
  )
}

/**
 * Everything after the claim up to and including settling the row. Returns what
 * the webhook's health needs, or `undefined` when there is nothing to report
 * (skipped, held, deferred, or the claim was lost).
 */
const attempt = async (
  job: WebhookDeliveryJobRef,
  delivery: WebhookDeliveryModel,
  claimStartedAt: number,
  settle: Settle,
): Promise<DeliveryOutcome | undefined> => {
  if (await isBlockedWorkspace(job.workspaceId)) {
    await settle({ outcome: "skipped", lastError: "The workspace is blocked" })
    return
  }
  const now = new Date()
  const webhook = await webhookSigningSecretService.loadForDelivery(
    { webhookId: job.webhookId, workspaceId: job.workspaceId },
    now,
  )
  if (!webhook) {
    await settle({ outcome: "skipped", lastError: "The webhook was deleted" })
    return
  }
  const hold = holdSettlement(webhook, now)
  if (hold) {
    // A pause pushes the row to its end without a wake-up of its own: the
    // webhook's one resume job wakes the rows, a few at a time.
    await settle(hold, { wakeWhenDue: false })
    return
  }

  const outcome = await send(webhook, delivery, claimStartedAt)
  if (outcome === "leaseTooShort") {
    logger.warn(
      { deliveryId: job.id, webhookId: job.webhookId },
      "Webhook delivery deferred: too little of the lease was left to send",
    )
    await settle({
      outcome: "deferred",
      nextAttemptAt: new Date(Date.now() + LEASE_SHORT_DEFER_MS),
    })
    return
  }
  const settlement: WebhookDeliverySettlement =
    outcome.kind === "succeeded"
      ? { outcome: "succeeded", lastResponseStatus: outcome.status }
      : toFailureSettlement({
          attemptCount: delivery.attemptCount,
          now: new Date(),
          outcome,
          retryDelaysSeconds: env.WEBHOOK_DELIVERY_RETRY_DELAYS,
        })
  if (!(await settle(settlement))) {
    logLostClaim(job)
    return
  }
  logger.info(
    {
      deliveryId: job.id,
      webhookId: job.webhookId,
      attempt: delivery.attemptCount,
      outcome: settlement.outcome,
      status: outcome.status,
    },
    "Webhook delivery attempted",
  )
  return outcome
}

/**
 * Wakes the consumer when a settled retry or deferral comes due, so one
 * webhook's backlog cannot starve the others' retries behind the sweeper's
 * batch limit. Best effort: the sweeper remains the safety net.
 */
const wakeWhenDue = async (
  scope: WebhookDeliveryScope,
  attemptCount: number,
  runAt: Date,
): Promise<void> => {
  try {
    await enqueueWebhookDeliveries([{ ...scope, attemptCount, runAt }])
  } catch (err) {
    logger.warn(
      { err, deliveryId: scope.id, webhookId: scope.webhookId },
      "Could not schedule the webhook delivery wake-up; the sweeper will wake it",
    )
  }
}

/**
 * A wake-up that fired before the database says the row is due (the worker's
 * clock runs ahead of it) would leave a pending row to the slow sweeper:
 * queue it once more for the time the database computes. Any other state needs
 * nothing (taken, finished, gone, or due much later: a stale job). Best effort,
 * like `wakeWhenDue`.
 */
const rewakeIfEarly = async (scope: WebhookDeliveryScope): Promise<void> => {
  try {
    const state = await webhookDeliveryService.getDueIn(scope)
    if (
      state?.status !== "pending" ||
      state.dueInMs <= 0 ||
      state.dueInMs > MAX_CLOCK_SKEW_MS
    ) {
      return
    }
    await enqueueWebhookDeliveries([
      {
        ...scope,
        isRewake: true,
        runAt: new Date(Date.now() + state.dueInMs),
      },
    ])
  } catch (err) {
    logger.warn(
      { err, deliveryId: scope.id, webhookId: scope.webhookId },
      "Could not re-schedule an early webhook delivery wake-up; the sweeper will wake it",
    )
  }
}

/**
 * The row decides everything: a job whose row is taken, not due or finished
 * does nothing (the row is the source of truth, the job only a wake-up). Every
 * write is fenced by the claim token, so a worker that lost its lease neither
 * settles the row nor touches the webhook.
 */
async function claimAndDeliver(job: WebhookDeliveryJobRef): Promise<void> {
  const { isRewake, ...ref } = job
  const scope = { ...ref, createdAt: new Date(ref.createdAt) }
  const claimToken = crypto.randomUUID()
  const claimStartedAt = Date.now()
  const delivery = await webhookDeliveryService.claim({
    ...scope,
    claimToken,
    leaseSeconds: DELIVERY_LEASE_SECONDS,
  })
  if (!delivery) {
    // A rewake is the "once": it never asks for another.
    if (!isRewake) {
      await rewakeIfEarly(scope)
    }
    return
  }
  const settle: Settle = async (
    settlement,
    { wakeWhenDue: wakes } = { wakeWhenDue: true },
  ) => {
    const settled = await webhookDeliveryService.settle({
      ...scope,
      claimToken,
      settlement,
    })
    if (
      settled &&
      wakes &&
      (settlement.outcome === "retry" || settlement.outcome === "deferred")
    ) {
      await wakeWhenDue(scope, delivery.attemptCount, settlement.nextAttemptAt)
    }
    return settled
  }

  let outcome: DeliveryOutcome | undefined
  try {
    outcome = await attempt(job, delivery, claimStartedAt, settle)
  } catch (err) {
    // The row is ours and `processing`: settle it now, or it burns the lease and its attempts with no trace.
    logger.error(
      { err, deliveryId: job.id, webhookId: job.webhookId },
      "Webhook delivery failed while preparing the attempt",
    )
    const settlement = toFailureSettlement({
      attemptCount: delivery.attemptCount,
      now: new Date(),
      outcome: {
        kind: "retry",
        status: null,
        retryAfterSeconds: null,
        error: PREPARE_ERROR,
      },
      retryDelaysSeconds: env.WEBHOOK_DELIVERY_RETRY_DELAYS,
    })
    if (!(await settle(settlement))) {
      logLostClaim(job)
    }
    return
  }
  if (outcome) {
    await updateWebhookHealth(outcome, {
      id: job.webhookId,
      workspaceId: job.workspaceId,
    })
  }
}

/**
 * A wake-up that finds its webhook at the in-flight cap is dropped: the row
 * stays pending and due, untouched, and the webhook's one busy drain (a
 * deduplicated heartbeat job, see `drainBusyWebhook`) and every delivery that
 * finishes (`wakeNextWhenBusy`) wake it as slots free up. Re-adding every turned-away job instead would cycle a backlog of N
 * rows through the queue again and again. Best effort, like every wake-up:
 * the sweeper is the safety net.
 */
const armBusyDrain = async (job: WebhookDeliveryJobRef): Promise<void> => {
  try {
    await markWebhookBusy(job.webhookId)
    await enqueueWebhookBusyDrain({
      webhookId: job.webhookId,
      workspaceId: job.workspaceId,
    })
  } catch (err) {
    logger.warn(
      { err, deliveryId: job.id, webhookId: job.webhookId },
      "Could not arm the busy drain of a webhook at its in-flight cap; the sweeper will wake its rows",
    )
  }
}

/**
 * One attempt at one delivery, under the webhook's in-flight cap: at the cap
 * the job is dropped and the busy drain armed (Redis only, the row is not
 * claimed); the permit is returned when the attempt ends, and expires with its
 * lease if this process dies first.
 */
export async function deliverWebhook(
  job: WebhookDeliveryJobRef,
): Promise<void> {
  const release = await acquireDeliveryPermit(
    job.webhookId,
    DELIVERY_LEASE_SECONDS * 1000,
  )
  if (!release) {
    await armBusyDrain(job)
    return
  }
  try {
    await claimAndDeliver(job)
  } finally {
    await release()
    await wakeNextWhenBusy({
      webhookId: job.webhookId,
      workspaceId: job.workspaceId,
    })
  }
}
