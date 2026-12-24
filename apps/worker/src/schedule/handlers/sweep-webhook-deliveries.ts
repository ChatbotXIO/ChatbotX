import { webhookDeliveryService } from "@chatbotx.io/business"
import { getChildLogger } from "@chatbotx.io/logger"
import { enqueueWebhookDeliveries } from "@chatbotx.io/worker-config"
import {
  loadSweepCursor,
  saveSweepCursor,
} from "../../webhook-delivery/sweep-cursor"

const log = getChildLogger("sweep-webhook-deliveries")

/** Per run (every 15s): bounds what one sweep wakes, so a backlog drains over several runs. */
export const SWEEP_BATCH_SIZE = 200
export const EXPIRE_BATCH_SIZE = 1000
/** Expiry repeats full batches within this budget, well under the 15s interval, so a backlog drains in one run. */
export const EXPIRE_TIME_BUDGET_MS = 10_000

/**
 * The outbox sweep of outbound message webhooks. Wakes the consumer for due
 * rows nobody is working on (the enqueue after commit was lost, a worker died
 * holding the lease, or a retry came due); it claims nothing itself, so a
 * wake-up that is not needed costs nothing and spends no attempt. Listing is a
 * read, so repeating it would return the same rows: one batch per run (retries
 * and deferrals wake themselves, see `deliverWebhook`). A run looks at a
 * bounded window of due rows, continuing from where the previous run stopped
 * (a persisted cursor, wrapping to the start at the end of the due rows), so a
 * large backlog of paused webhooks' rows cannot make one run scan it all. Then fails rows too old
 * to be delivered, so no live row ever reaches a compressed chunk; that step
 * changes the rows it selects, so it repeats while batches come back full.
 * The two steps are independent: one failing never skips the other.
 */
export async function sweepWebhookDeliveries(): Promise<void> {
  try {
    const { rows, next } = await webhookDeliveryService.listDue(
      SWEEP_BATCH_SIZE,
      await loadSweepCursor(),
    )
    await enqueueWebhookDeliveries(rows)
    await saveSweepCursor(next)
    if (rows.length > 0) {
      log.info({ count: rows.length }, "Woke due webhook deliveries")
    }
  } catch (err) {
    log.warn({ err }, "Could not wake due webhook deliveries")
  }
  try {
    const deadline = Date.now() + EXPIRE_TIME_BUDGET_MS
    let expired = 0
    let batch: number
    do {
      batch = await webhookDeliveryService.expireStale(EXPIRE_BATCH_SIZE)
      expired += batch
    } while (batch >= EXPIRE_BATCH_SIZE && Date.now() < deadline)
    if (expired > 0) {
      log.warn({ expired }, "Failed webhook deliveries that waited too long")
    }
  } catch (err) {
    log.warn({ err }, "Could not expire stale webhook deliveries")
  }
}
