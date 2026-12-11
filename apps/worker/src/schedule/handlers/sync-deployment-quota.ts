import {
  deploymentQuotaService,
  getDeploymentLimitRows,
  notifyLicenseNotices,
  utcMonthBounds,
} from "@chatbotx.io/business/license/deployment"
import { cacheConnections } from "@chatbotx.io/redis"
import { logger } from "../../lib/logger"

/** Long enough to outlive any month, short enough not to leak keys forever. */
const WARNING_DEDUPE_TTL_SECONDS = 40 * 24 * 60 * 60

/**
 * Enterprise-only reconcile of the license deployment pool: re-grounds its
 * usage on the source tables, rolls the UTC month (recording the closing
 * month's reported usage, then zeroing the period metrics and their live
 * counters), records the current month, then warns (log + one email to
 * platform super-admins) once per metric per period when a metric crosses its
 * `warnAt` or is blocked.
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

  await emitWarnings(start)
  await notifyLicenseNotices(["limitWarn", "limitBlocked"])
}

const emitWarnings = async (periodStart: Date): Promise<void> => {
  const rows = await getDeploymentLimitRows()
  const client = await cacheConnections.useExisting()
  for (const row of rows) {
    // An expired license shows its limits but enforces none: no warnings.
    if (!row.enforced || (row.health !== "warn" && row.health !== "blocked")) {
      continue
    }
    const dedupeKey = `license-warn:${row.metric}:${periodStart.toISOString()}`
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
          metric: row.metric,
          used: row.used,
          limit: row.limit,
          hardCeiling: row.hardCeiling,
          health: row.health,
        },
        "license: deployment pool usage crossed its warning threshold; buy more capacity or contact sales",
      )
    }
  }
}
