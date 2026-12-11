import { utcMonthBounds } from "@chatbotx.io/analytics/mac-period"
import {
  deploymentQuotaService,
  type LicenseNotice,
  notifyLicenseNotices,
} from "@chatbotx.io/business/license/deployment"
import { cacheConnections } from "@chatbotx.io/redis"
import { logger } from "../../lib/logger"

/** Long enough to outlive any month, short enough not to leak keys forever. */
const WARNING_DEDUPE_TTL_SECONDS = 40 * 24 * 60 * 60

/**
 * Enterprise-only reconcile of the license deployment pool: re-grounds its
 * usage on the source tables, rolls the UTC month (recording the closing
 * month's reported usage, then zeroing the period metrics and their live
 * counters), records the current month, then warns (one email to platform
 * super-admins, plus a log line once per metric per period) when a metric
 * crosses its `warnAt` or is blocked. The limit rows are computed once, for
 * both the emails and the logs.
 */
export const syncDeploymentQuota = async (): Promise<void> => {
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

  const notices = await notifyLicenseNotices(["limitWarn", "limitBlocked"])
  await emitWarnings(notices, start)
}

/** Logs each limit notice once per metric and period (SET NX dedupe). */
const emitWarnings = async (
  notices: LicenseNotice[],
  periodStart: Date,
): Promise<void> => {
  const client = await cacheConnections.useExisting()
  for (const notice of notices) {
    // Only enforced limits produce limit notices: an expired license shows
    // its limits but enforces none.
    if (notice.kind !== "limitWarn" && notice.kind !== "limitBlocked") {
      continue
    }
    const dedupeKey = `license-warn:${notice.metric}:${periodStart.toISOString()}`
    const first = await client.set(
      dedupeKey,
      "1",
      "EX",
      WARNING_DEDUPE_TTL_SECONDS,
      "NX",
    )
    if (first === "OK") {
      logger.warn(
        {
          metric: notice.metric,
          used: notice.used,
          limit: notice.limit,
          kind: notice.kind,
        },
        "license: deployment pool usage crossed its warning threshold; buy more capacity or contact sales",
      )
    }
  }
}
