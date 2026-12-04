import {
  deliverDueConnectLinkCallbacks,
  sweepConnectLinks,
} from "@chatbotx.io/business/connect-link/callback-delivery"
import { getChildLogger } from "@chatbotx.io/logger"
import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"
import { isBlockedWorkspace } from "../../lib/is-blocked-workspace"

const LOCK_KEY = "schedule:sweep-connect-links"
const LOCK_TIMEOUT_SECONDS = 55
const LOCK_ACQUIRE_RETRY_SECONDS = 5

const log = getChildLogger("sweep-connect-links")

/**
 * Once a minute: records each expired link exactly once (queuing its
 * callback), then delivers every callback that is due. A blocked workspace's
 * delivery is a bare return — it is retried when the claim lease lapses, never
 * dead-lettered.
 */
export async function sweepConnectLinksJob(): Promise<void> {
  try {
    await distributedLock.runExclusive({
      key: LOCK_KEY,
      timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
      retryTimeoutInSeconds: LOCK_ACQUIRE_RETRY_SECONDS,
      fn: async () => {
        const errors: unknown[] = []
        let swept = { expired: 0, purged: 0 }
        let delivery = { delivered: 0, retried: 0, gaveUp: 0 }
        try {
          swept = await sweepConnectLinks()
        } catch (err) {
          log.error({ err }, "sweepConnectLinks: sweep failed")
          errors.push(err)
        }
        try {
          delivery = await deliverDueConnectLinkCallbacks({
            isBlocked: isBlockedWorkspace,
          })
        } catch (err) {
          log.error({ err }, "sweepConnectLinks: callback delivery failed")
          errors.push(err)
        }
        if (
          swept.expired ||
          swept.purged ||
          delivery.delivered ||
          delivery.retried ||
          delivery.gaveUp
        ) {
          log.info({ ...swept, ...delivery }, "sweepConnectLinks: done")
        }
        if (errors.length > 0) {
          throw errors[0]
        }
      },
    })
  } catch (err) {
    if (
      isLockAcquisitionError(err, LOCK_KEY) &&
      (await distributedStore.exists(LOCK_KEY))
    ) {
      log.warn(
        { err },
        "sweepConnectLinks: skipped because another run still holds the lock",
      )
      return
    }
    throw err
  }
}
