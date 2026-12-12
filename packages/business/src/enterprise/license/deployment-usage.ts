import { utcMonthStart } from "@chatbotx.io/analytics/mac-period"
import { deploymentQuotaRepository } from "@chatbotx.io/database/repositories/deployment-quota"
import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"
import { logger } from "../../logger"
import { deploymentQuotaService } from "./deployment-quota.service"
import {
  type LicenseLimitKey,
  type LicenseQuotaMetric,
  REPORTED_PERIOD_MONTHS,
  resolveLicenseLimitsByMetric,
} from "./schema"
import { getLicense, isLicenseEntitled } from "./service"

type LimitHealth = "ok" | "warn" | "blocked" | "unlimited"

export interface DeploymentLimitRow {
  /**
   * Whether the gate enforces this limit now. `false` for an expired license:
   * its signed limits are shown for reference but nothing is blocked (D1).
   */
  enforced: boolean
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

/**
 * Reported usage of the current license for one UTC month, as recorded by the
 * deployment-quota sync. "Reported usage", not a billing ledger.
 */
export interface ReportedUsagePeriod {
  botMessagesUsed: number
  channelsPeak: number
  macUsed: number
  monthlyBotMessagesUsed: number
  /** Last time a sync raised or confirmed this month. */
  observedAt: string
  periodEnd: string
  periodStart: string
  teamMembersPeak: number
  workspacesPeak: number
}

export interface DeploymentUsageSnapshot {
  metrics: Record<LicenseQuotaMetric, number>
  /** UTC month the period metrics (MAC, monthly bot messages) belong to. */
  periodStart: string
  /** The current license's recorded months, oldest first (last 13 months). */
  periods: ReportedUsagePeriod[]
}

const listReportedPeriods = async (
  licenseId: string | null,
  now: Date,
): Promise<ReportedUsagePeriod[]> => {
  if (!licenseId) {
    return []
  }
  const since = utcMonthStart(now, -(REPORTED_PERIOD_MONTHS - 1))
  const rows = await deploymentQuotaRepository.listPeriods(licenseId, since)
  return rows.map((row) => ({
    periodStart: row.periodStart.toISOString(),
    periodEnd: row.periodEnd.toISOString(),
    observedAt: row.observedAt.toISOString(),
    workspacesPeak: row.workspacesPeak,
    channelsPeak: row.channelsPeak,
    teamMembersPeak: row.teamMembersPeak,
    macUsed: row.macUsed,
    monthlyBotMessagesUsed: row.monthlyBotMessagesUsed,
    botMessagesUsed: row.botMessagesUsed,
  }))
}

/**
 * Current deployment usage per license metric, without the recorded months:
 * one HMGET of the live counters and their period marker. `teamMembers` is
 * the count the quota sync grounded, not a fresh deployment-wide count.
 * `null` outside enterprise.
 */
const getDeploymentMetrics = async (): Promise<Record<
  LicenseQuotaMetric,
  number
> | null> => {
  const live = await deploymentQuotaService.getLiveUsage()
  if (!live) {
    return null
  }
  return {
    workspaces: live.workspaces,
    channels: live.channels,
    teamMembers: live.teamMembers,
    mac: live.mac,
    botMessages: live.botMessages,
    monthlyBotMessages: live.monthlyBotMessages,
  }
}

/** Deployment usage as the vendor receives it for true-up. `null` outside enterprise. */
export const getDeploymentUsage =
  async (): Promise<DeploymentUsageSnapshot | null> => {
    const now = new Date()
    const [metrics, license] = await Promise.all([
      getDeploymentMetrics(),
      getLicense(),
    ])
    if (!metrics) {
      return null
    }
    return {
      periodStart: utcMonthStart(now).toISOString(),
      metrics,
      periods: await listReportedPeriods(license.licenseId, now),
    }
  }

const healthOf = (
  used: number,
  resolved: { hardCeiling: number; warnAt: number } | null,
  enforced: boolean,
): LimitHealth => {
  if (!resolved) {
    return "unlimited"
  }
  if (used >= resolved.hardCeiling) {
    // Nothing is blocked while a limit is not enforced.
    return enforced ? "blocked" : "warn"
  }
  return used >= resolved.warnAt ? "warn" : "ok"
}

/**
 * Usage vs base limit per metric, with warn/hard thresholds, for the admin
 * page and API. An entitled license (`valid`, `grace`) shows enforced limits;
 * an expired one shows its signed limits as not enforced; `missing` and
 * `invalid` have no readable limits.
 */
export const getDeploymentLimitRows = async (): Promise<
  DeploymentLimitRow[]
> => {
  // Limit rows need only the current usage, never the recorded months.
  const [license, metrics] = await Promise.all([
    getLicense(),
    getDeploymentMetrics(),
  ])
  const enforced = isLicenseEntitled(license.state)
  const shown = enforced || license.state === "expired"
  return resolveLicenseLimitsByMetric(license).map(
    ({ key, metric, resolved: signed }) => {
      const resolved = shown ? signed : null
      const used = metrics?.[metric] ?? 0
      return {
        key,
        metric,
        used,
        enforced,
        limit: resolved?.limit ?? null,
        hardCeiling: resolved?.hardCeiling ?? null,
        warnAt: resolved?.warnAt ?? null,
        health: healthOf(used, resolved, enforced),
      }
    },
  )
}

const LAST_REFRESH_KEY = "license.lastRefresh"

export interface LastRefresh {
  at: string
  /** When a refresh last succeeded (`refreshed` / `unchanged`); kept across failures. */
  lastSuccessAt?: string | null
  outcome: string
}

const isRefreshSuccess = (outcome: string): boolean =>
  outcome === "refreshed" || outcome === "unchanged"

type ParsedLastRefresh =
  | { ok: true; value: LastRefresh | null }
  | { ok: false; raw: string }

const readLastRefresh = async (): Promise<ParsedLastRefresh> => {
  const raw = await instanceSettingRepository.get(LAST_REFRESH_KEY)
  if (!raw) {
    return { ok: true, value: null }
  }
  try {
    return { ok: true, value: JSON.parse(raw) as LastRefresh }
  } catch (err) {
    logger.error(
      { err, key: LAST_REFRESH_KEY },
      "license: the last-refresh record is unreadable",
    )
    return { ok: false, raw }
  }
}

const LAST_SUCCESS_AT_PATTERN = /"lastSuccessAt"\s*:\s*"([^"]+)"/

/** Best effort: recover `lastSuccessAt` from a record that no longer parses. */
const salvageLastSuccessAt = (raw: string): string | null => {
  const match = LAST_SUCCESS_AT_PATTERN.exec(raw)
  const value = match?.[1]
  return value && !Number.isNaN(Date.parse(value)) ? value : null
}

export const recordLicenseRefresh = async (
  outcome: string,
  at = new Date(),
): Promise<void> => {
  let lastSuccessAt: string | null = at.toISOString()
  if (!isRefreshSuccess(outcome)) {
    const previous = await readLastRefresh()
    lastSuccessAt = previous.ok
      ? (previous.value?.lastSuccessAt ?? null)
      : salvageLastSuccessAt(previous.raw)
  }
  await instanceSettingRepository.set(
    LAST_REFRESH_KEY,
    JSON.stringify({
      at: at.toISOString(),
      outcome,
      lastSuccessAt,
    } satisfies LastRefresh),
  )
}

export const getLastLicenseRefresh = async (): Promise<LastRefresh | null> => {
  const record = await readLastRefresh()
  if (record.ok) {
    return record.value
  }
  // Unreadable is not "never refreshed": report it as a failure so the
  // "refresh failing" notice still fires.
  return {
    at: new Date().toISOString(),
    outcome: "failed:unreadable",
    lastSuccessAt: salvageLastSuccessAt(record.raw),
  }
}
