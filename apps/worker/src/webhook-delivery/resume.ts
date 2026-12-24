import { webhookDeliveryService } from "@chatbotx.io/business"
import {
  enqueueWebhookDeliveries,
  enqueueWebhookDrain,
  enqueueWebhookResume,
  type WebhookDeliveryJobData,
} from "@chatbotx.io/worker-config"
import { logger } from "../lib/logger"
import { beginProbe } from "./breaker"
import { canSendToWebhook } from "./sendable"
import { MAX_CLOCK_SKEW_MS } from "./timing"

/** Rows woken when a pause ends: enough to see whether the endpoint is back, few enough to cost nothing if it is not. */
export const PROBE_BATCH_SIZE = 3
/** Rows woken per drain step, and the gap between steps: about 50 rows/s, past what the per-webhook cap lets through. */
export const DRAIN_BATCH_SIZE = 100
export const DRAIN_INTERVAL_MS = 2000

type ResumeJob = Extract<WebhookDeliveryJobData, { type: "resume" }>["data"]
type DrainJob = Extract<WebhookDeliveryJobData, { type: "drain" }>["data"]

/** The one re-run of a resume that ran before the database clock reached the end of the pause. */
const RESUME_REWAKE_DELAY_MS = MAX_CLOCK_SKEW_MS + 1000

/**
 * Nothing was due although the pause is (about) over: the worker's clock may
 * run ahead of the database's, whose `now()` decides what is due. Runs the
 * resume once more a little later. A rewake never asks for another, and a gap
 * beyond the skew bound means a stale job. Best effort: the sweeper is the net.
 */
const rewakeIfEarly = async (
  job: ResumeJob,
  pausedUntil: Date,
): Promise<void> => {
  if (
    job.isRewake ||
    Math.abs(pausedUntil.getTime() - Date.now()) > MAX_CLOCK_SKEW_MS
  ) {
    return
  }
  try {
    await enqueueWebhookResume({
      delayMs: RESUME_REWAKE_DELAY_MS,
      isRewake: true,
      pausedUntil,
      webhookId: job.webhookId,
      workspaceId: job.workspaceId,
    })
  } catch (err) {
    logger.warn(
      { err, webhookId: job.webhookId },
      "Could not re-schedule an early webhook resume; the sweeper will wake its rows",
    )
  }
}

/**
 * The end of a breaker pause: wakes a small probe batch of the webhook's
 * waiting rows and half-opens the breaker. A success starts the drain
 * (`drainWebhookDeliveries`); a failure pauses the webhook again, so the
 * backlog is never touched while the endpoint is down. Does nothing when this
 * pause is no longer the current one (the user resumed it, or it was paused
 * again, which schedules its own job).
 */
export async function resumeWebhookDeliveries(job: ResumeJob): Promise<void> {
  const state = await webhookDeliveryService.getWebhookState({
    id: job.webhookId,
    workspaceId: job.workspaceId,
  })
  const pausedUntil = new Date(job.pausedUntil)
  if (
    !state?.active ||
    state.disabledAt ||
    state.pausedUntil?.getTime() !== pausedUntil.getTime()
  ) {
    return
  }
  const { rows: probe, last } = await webhookDeliveryService.listWaiting({
    limit: PROBE_BATCH_SIZE,
    webhookId: job.webhookId,
    workspaceId: job.workspaceId,
  })
  if (!last) {
    await rewakeIfEarly(job, pausedUntil)
    return
  }
  await beginProbe(job.webhookId, last)
  await enqueueWebhookDeliveries(probe)
  logger.info(
    { webhookId: job.webhookId, probe: probe.length },
    "Webhook pause ended; probing with waiting deliveries",
  )
}

/**
 * One step of the drain after a successful probe: wakes the next batch of the
 * webhook's waiting rows and, when the batch was full, schedules the next step
 * after a short gap. It stops when the webhook was paused again, turned off or
 * deleted; the rows left wait for the next probe (or the sweeper).
 */
export async function drainWebhookDeliveries(job: DrainJob): Promise<void> {
  if (!(await canSendToWebhook(job))) {
    return
  }
  const { rows: batch, last } = await webhookDeliveryService.listWaiting({
    after: job.after,
    limit: DRAIN_BATCH_SIZE,
    webhookId: job.webhookId,
    workspaceId: job.workspaceId,
  })
  if (!last) {
    return
  }
  await enqueueWebhookDeliveries(batch)
  if (batch.length === DRAIN_BATCH_SIZE) {
    await enqueueWebhookDrain(
      {
        after: last,
        webhookId: job.webhookId,
        workspaceId: job.workspaceId,
      },
      DRAIN_INTERVAL_MS,
    )
  }
}
