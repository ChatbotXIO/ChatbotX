import { webhookDeliveryService } from "@chatbotx.io/business"
import { cacheConnections } from "@chatbotx.io/redis"
import { enqueueWebhookDeliveries } from "@chatbotx.io/worker-config"
import { env } from "../env"
import { logger } from "../lib/logger"
import { withRedisTimeout } from "./redis-timeout"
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

const busyKey = (webhookId: string) => `webhook-delivery:busy:${webhookId}`
const wokenKey = (rowId: string) => `webhook-delivery:busy-woken:${rowId}`

type WebhookRef = { webhookId: string; workspaceId: string }

/** Redis is an optimisation here: a failure is a warn and the sweeper and heartbeat cover. */
const bestEffort = async <T>(
  work: () => Promise<T>,
  what: string,
  webhookId: string,
): Promise<T | undefined> => {
  try {
    return await withRedisTimeout(work())
  } catch (err) {
    logger.warn({ err, webhookId }, `Webhook busy state unavailable (${what})`)
  }
}

/** Marks the webhook busy (or keeps it so). */
export const markWebhookBusy = async (webhookId: string): Promise<void> => {
  await bestEffort(
    async () => {
      const redis = await cacheConnections.useExisting()
      await redis.set(busyKey(webhookId), "1", "EX", BUSY_MARKER_TTL_SECONDS)
    },
    "mark",
    webhookId,
  )
}

export const clearWebhookBusy = async (webhookId: string): Promise<void> => {
  await bestEffort(
    async () => {
      const redis = await cacheConnections.useExisting()
      await redis.del(busyKey(webhookId))
    },
    "clear",
    webhookId,
  )
}

const isWebhookBusy = async (webhookId: string): Promise<boolean> =>
  (await bestEffort(
    async () => {
      const redis = await cacheConnections.useExisting()
      return (await redis.exists(busyKey(webhookId))) === 1
    },
    "check",
    webhookId,
  )) === true

/** Keeps the rows this caller is the first to claim (SET NX), at most `count`; a row two finishers both listed goes to one. */
const claimRows = async <Row extends { id: string }>(
  rows: Row[],
  count: number,
  webhookId: string,
): Promise<Row[]> => {
  const claimed: Row[] = []
  for (const row of rows) {
    if (claimed.length >= count) {
      break
    }
    const isFirst = await bestEffort(
      async () => {
        const redis = await cacheConnections.useExisting()
        return (
          (await redis.set(
            wokenKey(row.id),
            "1",
            "EX",
            WOKEN_ROW_TTL_SECONDS,
            "NX",
          )) === "OK"
        )
      },
      "claim",
      webhookId,
    )
    if (isFirst) {
      claimed.push(row)
    }
  }
  return claimed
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
    const next = await claimRows(due, 1, ref.webhookId)
    await enqueueWebhookDeliveries(next)
  } catch (err) {
    logger.warn(
      { err, webhookId: ref.webhookId },
      "Could not wake the next row of a busy webhook; the heartbeat or sweeper will",
    )
  }
}
