import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"
import { userQuotaService } from "../../user-quota/service"
import { getDeploymentPoolUserId } from "./deployment-pool"
import {
  LICENSE_LIMIT_KEYS,
  LICENSE_LIMIT_TO_QUOTA_METRIC,
  type LicenseLimitKey,
  type LicenseQuotaMetric,
  resolveLicenseLimit,
} from "./schema"
import { getLicense, isLicenseEntitled } from "./service"

export type LimitHealth = "ok" | "warn" | "blocked" | "unlimited"

export interface DeploymentLimitRow {
  /** Hard ceiling the gate enforces (display limit × hard percent). */
  hardCeiling: number | null
  health: LimitHealth
  key: LicenseLimitKey
  /** Displayed (base) limit; `null` = unlimited. */
  limit: number | null
  metric: LicenseQuotaMetric
  used: number
  warnAt: number | null
}

export interface DeploymentUsageSnapshot {
  metrics: Record<LicenseQuotaMetric, number>
  /** UTC month the period metrics (MAC, monthly bot messages) belong to. */
  periodStart: string
}

const utcMonthStartIso = (now: Date): string =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()

/** Pool usage as the vendor receives it for true-up. `null` before the pool exists. */
export const getDeploymentUsage =
  async (): Promise<DeploymentUsageSnapshot | null> => {
    const poolUserId = await getDeploymentPoolUserId()
    if (!poolUserId) {
      return null
    }
    const [live, teamMembers] = await Promise.all([
      userQuotaService.getLiveUsage(poolUserId),
      userQuotaService.countDistinctTeamMembersForDeployment(),
    ])
    return {
      periodStart: utcMonthStartIso(new Date()),
      metrics: {
        workspaces: live.workspaces,
        channels: live.channels,
        teamMembers,
        mac: live.mac,
        botMessages: live.botMessages,
        monthlyBotMessages: live.monthlyBotMessages,
      },
    }
  }

const healthOf = (
  used: number,
  resolved: { hardCeiling: number; warnAt: number } | null,
): LimitHealth => {
  if (!resolved) {
    return "unlimited"
  }
  if (used >= resolved.hardCeiling) {
    return "blocked"
  }
  return used >= resolved.warnAt ? "warn" : "ok"
}

/** Usage vs base limit per metric, with warn/hard thresholds, for the admin page and API. */
export const getDeploymentLimitRows = async (): Promise<
  DeploymentLimitRow[]
> => {
  const [license, usage] = await Promise.all([
    getLicense(),
    getDeploymentUsage(),
  ])
  const entitled = isLicenseEntitled(license.state)
  return LICENSE_LIMIT_KEYS.map((key) => {
    const metric = LICENSE_LIMIT_TO_QUOTA_METRIC[key]
    const resolved = entitled ? resolveLicenseLimit(license, key) : null
    const used = usage?.metrics[metric] ?? 0
    return {
      key,
      metric,
      used,
      limit: resolved?.limit ?? null,
      hardCeiling: resolved?.hardCeiling ?? null,
      warnAt: resolved?.warnAt ?? null,
      health: healthOf(used, resolved),
    }
  })
}

const LAST_REFRESH_KEY = "license.lastRefresh"

export interface LastRefresh {
  at: string
  outcome: string
}

export const recordLicenseRefresh = async (
  outcome: string,
  at = new Date(),
): Promise<void> => {
  await instanceSettingRepository.set(
    LAST_REFRESH_KEY,
    JSON.stringify({ at: at.toISOString(), outcome } satisfies LastRefresh),
  )
}

export const getLastLicenseRefresh = async (): Promise<LastRefresh | null> => {
  const raw = await instanceSettingRepository.get(LAST_REFRESH_KEY)
  if (!raw) {
    return null
  }
  try {
    return JSON.parse(raw) as LastRefresh
  } catch {
    return null
  }
}
