import {
  isCloud,
  refreshLicense as refreshLicenseToken,
} from "@chatbotx.io/business"
import { notifyLicenseNotices } from "@chatbotx.io/business/license/deployment"
import { getChildLogger } from "@chatbotx.io/logger"
import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"

const LOCK_KEY = "schedule:refresh-license"
const LOCK_TTL_SECONDS = 60
const log = getChildLogger("refresh-license")

export async function refreshLicense(): Promise<void> {
  // Cloud licenses are not renewed through the vendor refresh endpoint.
  if (isCloud()) {
    return
  }

  try {
    await distributedLock.runExclusive({
      key: LOCK_KEY,
      timeoutInSeconds: LOCK_TTL_SECONDS,
      retryTimeoutInSeconds: 0,
      fn: async () => {
        try {
          await refreshLicenseToken()
        } finally {
          // Expiry, grace and refresh-failure notices follow the refresh that
          // may have changed them, and still go out when it throws; limit
          // notices go out with the quota sync.
          await notifyLicenseNotices([
            "expiring",
            "grace",
            "expired",
            "refreshFailing",
          ])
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
        "refreshLicense: skipped because another refresh still holds the lock",
      )
      return
    }

    throw err
  }
}
