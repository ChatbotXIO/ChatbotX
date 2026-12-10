import { userQuotaService } from "@chatbotx.io/business"
import {
  getDeploymentLimitRows,
  getDeploymentPoolUserId,
} from "@chatbotx.io/business/license/deployment"
import { cacheConnections } from "@chatbotx.io/redis"
import { logger } from "../../lib/logger"

/** Long enough to outlive any month, short enough not to leak keys forever. */
const WARNING_DEDUPE_TTL_SECONDS = 40 * 24 * 60 * 60

export const utcMonthBounds = (now: Date): { start: Date; end: Date } => ({
  start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
  end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
})

/**
 * Enterprise-only reconcile of the license deployment pool: re-grounds its
 * usage on the source tables, rolls the UTC month (zeroing the period metrics
 * and their live counters), then warns once per metric per period when a
 * metric crosses its `warnAt`.
 */
export const syncDeploymentQuota = async (): Promise<void> => {
  const poolUserId = await getDeploymentPoolUserId()
  if (!poolUserId) {
    logger.warn("license: no deployment pool user yet; skipping quota sync")
    return
  }

  const { start, end } = utcMonthBounds(new Date())
  const { rolledOver } = await userQuotaService.reconcileDeploymentPoolUsage({
    poolUserId,
    periodStart: start,
    periodEnd: end,
  })
  if (rolledOver) {
    logger.info(
      { periodStart: start.toISOString() },
      "license: deployment pool rolled over to a new UTC month",
    )
  }

  await emitWarnings(start)
}

const emitWarnings = async (periodStart: Date): Promise<void> => {
  const rows = await getDeploymentLimitRows()
  const client = await cacheConnections.useExisting()
  for (const row of rows) {
    if (row.health !== "warn" && row.health !== "blocked") {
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
