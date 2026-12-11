import { utcMonthBounds } from "@chatbotx.io/analytics/mac-period"
import {
  deploymentQuotaService,
  notifyLicenseNotices,
} from "@chatbotx.io/business/license/deployment"
import {
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"
import { logger } from "../../lib/logger"

const LOCK_KEY = "schedule:sync-deployment-quota"
const LOCK_TTL_SECONDS = 60

/**
 * Enterprise-only reconcile of the license deployment pool: re-grounds its
 * usage on the source tables, rolls the UTC month (recording the closing
 * month's reported usage, then zeroing the period metrics and their live
 * counters), records the current month, then sends the limit notices (one
 * email to platform super-admins and one log line per metric, threshold and
 * period). One run at a time: an overlapping run is skipped.
 */
export const syncDeploymentQuota = async (): Promise<void> => {
  try {
    await distributedLock.runExclusive({
      key: LOCK_KEY,
      timeoutInSeconds: LOCK_TTL_SECONDS,
      retryTimeoutInSeconds: 0,
      fn: runSync,
    })
  } catch (err) {
    if (
      isLockAcquisitionError(err, LOCK_KEY) &&
      (await distributedStore.exists(LOCK_KEY))
    ) {
      logger.warn(
        { err },
        "syncDeploymentQuota: skipped because another run still holds the lock",
      )
      return
    }
    throw err
  }
}

const runSync = async (): Promise<void> => {
  const { start, end } = utcMonthBounds(new Date())
  const result = await deploymentQuotaService.reconcile({
    periodStart: start,
    periodEnd: end,
  })
  if (!result) {
    return
  }
  if (result.rolledOver) {
    logger.info(
      { periodStart: start.toISOString() },
      "license: deployment pool rolled over to a new UTC month",
    )
  }
  await notifyLicenseNotices(["limitWarn", "limitBlocked"])
}
