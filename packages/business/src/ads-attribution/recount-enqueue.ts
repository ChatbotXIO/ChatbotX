import { withTimeout } from "@chatbotx.io/utils"
import {
  adsAttributionQueue,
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
  const logFailure = (err: unknown): void => {
    logger.warn(
      {
        err,
        workspaceId: input.workspaceId,
        contactInboxId: input.contactInboxId,
      },
      "ads-attribution: recount enqueue failed",
    )
  }
  try {
    const job = buildAdsAttributionRecountJob({
      workspaceId: input.workspaceId,
      contactInboxId: input.contactInboxId,
      from: input.from.toISOString(),
      to: input.to.toISOString(),
    })
    // The failure is logged here, so a rejection that arrives after the
    // timeout abandoned the wait is still visible.
    const queued: Promise<unknown> = adsAttributionQueue.add(job.name, job.data)
    await withTimeout(queued.catch(logFailure), RECOUNT_ENQUEUE_TIMEOUT_MS)
  } catch (err) {
    logFailure(err)
  }
}

/**
 * A touch stored at `occurredAt` can change the facts of the next 7 days of
 * messages. Takes the times the touches were stored with (a Google click keeps
 * its own click time); nothing is queued when no touch was recorded.
 */
export const enqueueAdsAttributionRecountForTouches = (input: {
  workspaceId: string
  contactInboxId: string
  touches: readonly { occurredAt: Date }[]
}): Promise<void> => {
  const times = input.touches.map((touch) => touch.occurredAt.getTime())
  if (times.length === 0) {
    return Promise.resolve()
  }
  return enqueueAdsAttributionRecount({
    workspaceId: input.workspaceId,
    contactInboxId: input.contactInboxId,
    from: new Date(Math.min(...times)),
    to: new Date(Math.max(...times) + CONVERSATION_QUIET_MS),
  })
}
