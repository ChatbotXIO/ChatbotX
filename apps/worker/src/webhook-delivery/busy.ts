import { webhookDeliveryService } from "@chatbotx.io/business"
import {
  enqueueWebhookBusyDrain,
  enqueueWebhookDeliveries,
  type WebhookDeliveryJobData,
  type WebhookDeliveryJobRef,
  webhookBusyKey,
  webhookWokenKey,
} from "@chatbotx.io/worker-config"
import { env } from "../env"
import { logger } from "../lib/logger"
import { bestEffortRedis, type RedisClient } from "./redis-timeout"
import { canSendToWebhook } from "./sendable"

/**
 * A webhook is "busy" while a wake-up of one of its rows was turned away at
 * its in-flight cap. The marker lives this long unless refreshed: the
 * heartbeat (`drainBusyWebhook`) refreshes it while rows remain, so a marker
 * nobody refreshes is a webhook that drained or lost its chain.
 */
const BUSY_MARKER_TTL_SECONDS = 30
/** A row woken by a finishing delivery is not woken again by another finisher for this long. */
const WOKEN_ROW_TTL_SECONDS = 10

type WebhookRef = { webhookId: string; workspaceId: string }
type BusyDrainJob = Extract<
  WebhookDeliveryJobData,
  { type: "busyDrain" }
>["data"]

/** Redis is an optimisation here: a failure is a warn and the sweeper and heartbeat cover. */
const bestEffortBusyState = <T>(
  run: (redis: RedisClient) => Promise<T>,
  what: string,
  webhookId: string,
): Promise<T | undefined> =>
  bestEffortRedis(
    run,
    { webhookId },
    `Webhook busy state unavailable (${what})`,
  )

/** Marks the webhook busy (or keeps it so). */
const markWebhookBusy = async (webhookId: string): Promise<void> => {
  await bestEffortBusyState(
    (redis) =>
      redis.set(webhookBusyKey(webhookId), "1", "EX", BUSY_MARKER_TTL_SECONDS),
    "mark",
    webhookId,
  )
}

const clearWebhookBusy = async (webhookId: string): Promise<void> => {
  await bestEffortBusyState(
    (redis) => redis.del(webhookBusyKey(webhookId)),
    "clear",
    webhookId,
  )
}

const isWebhookBusy = async (webhookId: string): Promise<boolean> =>
  (await bestEffortBusyState(
    async (redis) => (await redis.exists(webhookBusyKey(webhookId))) === 1,
    "check",
    webhookId,
  )) === true

/** The first of the rows this caller is the first to claim (SET NX); a row two finishers both listed goes to one. */
const claimNextRow = async <Row extends { id: string }>(
  rows: Row[],
  webhookId: string,
): Promise<Row | undefined> => {
  for (const row of rows) {
    const isFirst = await bestEffortBusyState(
      async (redis) =>
        (await redis.set(
          webhookWokenKey(row.id),
          "1",
          "EX",
          WOKEN_ROW_TTL_SECONDS,
          "NX",
        )) === "OK",
      "claim",
      webhookId,
    )
    if (isFirst) {
      return row
    }
  }
}

/**
 * Self-clocking drain: a delivery that held a permit just freed a slot of its
 * webhook, so if the webhook is busy (its cap turned wake-ups away) wake its
 * oldest due row. A busy webhook that is paused, off or deleted stops being
 * busy (one state read, only on this path). Throughput then follows
 * completions (cap / latency), not a timer. A webhook that is not busy costs
 * one Redis read and no database query. Clears the marker when no due row is
 * left. Never throws: the heartbeat and the sweeper are the net.
 */
export const wakeNextWhenBusy = async (ref: WebhookRef): Promise<void> => {
  try {
    if (!(await isWebhookBusy(ref.webhookId))) {
      return
    }
    if (!(await canSendToWebhook(ref))) {
      await clearWebhookBusy(ref.webhookId)
      return
    }
    const { rows: due } = await webhookDeliveryService.listWaiting({
      // Rows already woken and not yet claimed sit at the head; look past them.
      limit: env.WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK * 2,
      ...ref,
    })
    if (due.length === 0) {
      await clearWebhookBusy(ref.webhookId)
      return
    }
    const next = await claimNextRow(due, ref.webhookId)
    if (next) {
      await enqueueWebhookDeliveries([next])
    }
  } catch (err) {
    logger.warn(
      { err, webhookId: ref.webhookId },
      "Could not wake the next row of a busy webhook; the heartbeat or sweeper will",
    )
  }
}

/**
 * The heartbeat of a busy webhook (see `enqueueWebhookBusyDrain`): throughput
 * follows finishing deliveries (`wakeNextWhenBusy`); this resumes a chain that
 * stalled (a lost wake-up, Redis down for a moment). One step: wakes up
 * to the in-flight cap's worth of its due rows, oldest first, and re-arms
 * itself while it found any. It stops when none are due, or the webhook is
 * paused (its resume job wakes the rows), off or deleted. Work is linear in
 * the backlog: each step touches a cap's worth of rows, never the whole of it.
 */
export async function drainBusyWebhook(job: BusyDrainJob): Promise<void> {
  const { bucket, ...webhook } = job
  if (!(await canSendToWebhook(webhook))) {
    await clearWebhookBusy(job.webhookId)
    return
  }
  const { rows: batch } = await webhookDeliveryService.listWaiting({
    limit: env.WEBHOOK_DELIVERY_MAX_IN_FLIGHT_PER_WEBHOOK,
    webhookId: job.webhookId,
    workspaceId: job.workspaceId,
  })
  if (batch.length === 0) {
    await clearWebhookBusy(job.webhookId)
    return
  }
  await markWebhookBusy(job.webhookId)
  await enqueueWebhookDeliveries(batch)
  await enqueueWebhookBusyDrain(webhook, Date.now(), bucket)
}

/**
 * A wake-up that finds its webhook at the in-flight cap is dropped: the row
 * stays pending and due, untouched, and the webhook's one busy drain (a
 * deduplicated heartbeat job, see `drainBusyWebhook`) and every delivery that
 * finishes (`wakeNextWhenBusy`) wake it as slots free up. Re-adding every turned-away job instead would cycle a backlog of N
 * rows through the queue again and again. Best effort, like every wake-up:
 * the sweeper is the safety net.
 */
export const armBusyDrain = async (
  job: WebhookDeliveryJobRef,
): Promise<void> => {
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
