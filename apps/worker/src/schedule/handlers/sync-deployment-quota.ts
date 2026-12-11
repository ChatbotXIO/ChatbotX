import { utcMonthBounds } from "@chatbotx.io/analytics/mac-period"
import {
  deploymentQuotaService,
  notifyLicenseNotices,
} from "@chatbotx.io/business/license/deployment"
import { logger } from "../../lib/logger"
import { runSweepExclusive } from "../../lib/sweep-exclusive"

const LOCK_KEY = "schedule:sync-deployment-quota"
const LOCK_TTL_SECONDS = 60
/** Warn when a run has used this share of the lock lifetime. */
const LOCK_LIFETIME_WARN_RATIO = 0.7

/**
 * Enterprise-only reconcile of the license deployment pool: re-grounds its
 * usage on the source tables, rolls the UTC month (recording the closing
 * month's reported usage, then zeroing the period metrics and their live
 * counters), records the current month, then sends the limit notices (one
 * email to platform super-admins and one log line per metric, threshold and
 * period). One run at a time: an overlapping run is skipped.
 */
export const syncDeploymentQuota = (): Promise<void> =>
  runSweepExclusive(LOCK_KEY, LOCK_TTL_SECONDS, runSync, {
    confirmHeld: true,
  })

const runSync = async (): Promise<void> => {
  const startedAt = Date.now()
  try {
    await reconcileAndNotify()
  } finally {
    const elapsedMs = Date.now() - startedAt
    if (elapsedMs > LOCK_TTL_SECONDS * 1000 * LOCK_LIFETIME_WARN_RATIO) {
      logger.warn(
        { elapsedMs, lockSeconds: LOCK_TTL_SECONDS },
        "syncDeploymentQuota: the run is close to the lock lifetime",
      )
    }
  }
}

const reconcileAndNotify = async (): Promise<void> => {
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
