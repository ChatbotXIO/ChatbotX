import { AD_TOUCH_LOOKBACK_MS } from "@chatbotx.io/database/repositories"
import { withTimeout } from "@chatbotx.io/utils"
import {
  type AdsAttributionJobData,
  adsAttributionQueue,
  buildAdsAttributionContactOrdersJob,
  buildAdsAttributionOrderJob,
  buildAdsAttributionRecountJob,
} from "@chatbotx.io/worker-config"
import { logger } from "../logger"
import { CONVERSATION_QUIET_MS } from "./constants"
import { isAdsAttributionEnabled } from "./keys"

/** The writer that committed never waits longer than this on the queue. */
const RECOUNT_ENQUEUE_TIMEOUT_MS = 2000

type RecountRange = {
  workspaceId: string
  contactInboxId: string
  from: Date
  /** The last instant whose messages can be affected. */
  to: Date
}

/**
 * Queues a job without ever throwing and without waiting long: the failure is
 * logged here, so a rejection that arrives after the timeout abandoned the
 * wait is still visible.
 */
const addBounded = async (
  job: { name: string; data: AdsAttributionJobData },
  context: Record<string, string>,
  message: string,
): Promise<void> => {
  const logFailure = (err: unknown): void => {
    logger.warn({ err, ...context }, message)
  }
  try {
    const queued: Promise<unknown> = adsAttributionQueue.add(job.name, job.data)
    await withTimeout(queued.catch(logFailure), RECOUNT_ENQUEUE_TIMEOUT_MS)
  } catch (err) {
    logFailure(err)
  }
}

/**
 * Asks for the facts of a contact inbox to be re-derived for messages in a
 * time range, after the write that can change them has committed (imported
 * history, a touch detected late). Never throws and never waits long on the
 * queue: a lost recount can leave a stale start or a stale credit, which is
 * accepted.
 */
export const enqueueAdsAttributionRecount = async (
  input: RecountRange,
): Promise<void> => {
  if (!isAdsAttributionEnabled()) {
    return
  }
  const job = buildAdsAttributionRecountJob({
    workspaceId: input.workspaceId,
    contactInboxId: input.contactInboxId,
    from: input.from.toISOString(),
    to: input.to.toISOString(),
  })
  await addBounded(
    job,
    { workspaceId: input.workspaceId, contactInboxId: input.contactInboxId },
    "ads-attribution: recount enqueue failed",
  )
}

/**
 * Asks for the fact of one order to be re-derived from its current state,
 * after the write that changed it has committed (placed, moved, paid, synced
 * or deleted). Never throws, never waits long; a lost job is accepted. The
 * job, not this writer, records when orders started being counted.
 */
export const enqueueOrderRecount = async (input: {
  workspaceId: string
  orderId: string
}): Promise<void> => {
  if (!isAdsAttributionEnabled()) {
    return
  }
  await addBounded(
    buildAdsAttributionOrderJob(input),
    { workspaceId: input.workspaceId, orderId: input.orderId },
    "ads-attribution: order recount enqueue failed",
  )
}

type TouchesInput = {
  workspaceId: string
  contactId: string
  touches: readonly { occurredAt: Date }[]
}

/** The earliest and latest stored times; null when no touch was recorded. */
const touchRange = (
  touches: TouchesInput["touches"],
): { from: Date; latest: number } | null => {
  const times = touches.map((touch) => touch.occurredAt.getTime())
  if (times.length === 0 || !isAdsAttributionEnabled()) {
    return null
  }
  return { from: new Date(Math.min(...times)), latest: Math.max(...times) }
}

const addContactOrdersRecount = (
  input: TouchesInput,
  range: { from: Date; latest: number },
): Promise<void> =>
  addBounded(
    buildAdsAttributionContactOrdersJob({
      workspaceId: input.workspaceId,
      contactId: input.contactId,
      from: range.from.toISOString(),
      to: new Date(
        Math.min(range.latest + AD_TOUCH_LOOKBACK_MS, Date.now()),
      ).toISOString(),
    }),
    { workspaceId: input.workspaceId, contactId: input.contactId },
    "ads-attribution: contact orders recount enqueue failed",
  )

/**
 * A touch stored with an inbound message can change the facts of the
 * contact's orders (on any inbox) created from that touch on. The message's
 * own fact needs no recount: its job is queued after the touch committed.
 * Never throws, never waits long; nothing is queued without a touch.
 */
export const enqueueContactOrdersRecountForTouches = async (
  input: TouchesInput,
): Promise<void> => {
  const range = touchRange(input.touches)
  if (range) {
    await addContactOrdersRecount(input, range)
  }
}

/**
 * A touch stored at `occurredAt` can change the facts of the next 7 days of
 * messages of its contact inbox, and of the next 7 days of orders of its
 * contact (on any inbox). Takes the times the touches were stored with (a
 * Google click keeps its own click time); nothing is queued when no touch was
 * recorded.
 */
export const enqueueAdsAttributionRecountForTouches = async (
  input: TouchesInput & { contactInboxId: string },
): Promise<void> => {
  const range = touchRange(input.touches)
  if (!range) {
    return
  }
  // Both never throw; together they wait at most one bound.
  await Promise.all([
    enqueueAdsAttributionRecount({
      workspaceId: input.workspaceId,
      contactInboxId: input.contactInboxId,
      from: range.from,
      to: new Date(range.latest + CONVERSATION_QUIET_MS),
    }),
    addContactOrdersRecount(input, range),
  ])
}
