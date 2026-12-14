import { isEnterprise } from "../../keys"
import {
  type DeploymentLimitRow,
  getDeploymentLimitRows,
  getLastLicenseRefresh,
  type LastRefresh,
} from "./deployment-usage"
import type { LicenseQuotaMetric } from "./schema"
import {
  getLicenseStatus,
  LICENSE_GRACE_PERIOD_DAYS,
  type LicenseStatus,
} from "./service"
import { MS_PER_DAY } from "./time"

/** Days before `licenseEndsAt` at which `expiring` fires, narrowest first. */
const LICENSE_EXPIRING_THRESHOLDS_DAYS = [7, 14, 30] as const

/** An online license whose refresh has failed this long gets `refreshFailing`. */
const LICENSE_REFRESH_FAILING_AFTER_MS = MS_PER_DAY

export type LicenseNoticeKind =
  | "expiring"
  | "grace"
  | "expired"
  | "refreshFailing"
  | "limitWarn"
  | "limitBlocked"

type LicenseNoticeSeverity = "warning" | "critical"

/**
 * One thing a platform admin should act on. `dedupeKey` names the notice,
 * its threshold and its period, so the notice email is sent once per key.
 */
export type LicenseNotice = { dedupeKey: string } & (
  | {
      kind: "expiring"
      severity: LicenseNoticeSeverity
      /** The threshold crossed (30, 14 or 7 days). */
      thresholdDays: number
      licenseEndsAt: string
      /** SSO and other licensed features stop here (contract end + grace). */
      graceEndsAt: string
    }
  | {
      kind: "grace"
      severity: "critical"
      graceEndsAt: string
    }
  | {
      kind: "expired"
      severity: "critical"
    }
  | {
      kind: "refreshFailing"
      severity: "warning"
      /** Last successful refresh, or the token's issue time if none was recorded. */
      failingSince: string
    }
  | {
      kind: "limitWarn" | "limitBlocked"
      severity: LicenseNoticeSeverity
      metric: LicenseQuotaMetric
      used: number
      limit: number | null
    }
)

interface LicenseNoticeInput {
  lastRefresh: LastRefresh | null
  license: LicenseStatus
  limitRows: DeploymentLimitRow[]
  now: Date
}

const utcMonthKey = (date: Date): string =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`

const expiringNotice = (
  license: LicenseStatus,
  licenseKey: string,
  now: Date,
): LicenseNotice | null => {
  if (license.state !== "valid" || !license.licenseEndsAt) {
    return null
  }
  const daysLeft = Math.ceil(
    (Date.parse(license.licenseEndsAt) - now.getTime()) / MS_PER_DAY,
  )
  // The narrowest threshold still at or above the days left (10 days → 14).
  const threshold = LICENSE_EXPIRING_THRESHOLDS_DAYS.find(
    (days) => daysLeft <= days,
  )
  if (threshold === undefined || daysLeft < 0) {
    return null
  }
  // The token stops renewing at the contract end, so grace runs from there.
  const graceEndsAt = new Date(
    Date.parse(license.licenseEndsAt) + LICENSE_GRACE_PERIOD_DAYS * MS_PER_DAY,
  ).toISOString()
  return {
    kind: "expiring",
    severity: threshold <= 7 ? "critical" : "warning",
    thresholdDays: threshold,
    licenseEndsAt: license.licenseEndsAt,
    graceEndsAt,
    dedupeKey: `expiring:${licenseKey}:${license.licenseEndsAt}:${threshold}`,
  }
}

/** Whether a failing refresh can raise `refreshFailing` for this license. */
const isRefreshWatched = (license: LicenseStatus): boolean =>
  license.delivery === "online" &&
  (license.state === "valid" || license.state === "grace")

const refreshFailingNotice = (
  license: LicenseStatus,
  lastRefresh: LastRefresh | null,
  licenseKey: string,
  now: Date,
): LicenseNotice | null => {
  if (
    !(isRefreshWatched(license) && lastRefresh?.outcome.startsWith("failed"))
  ) {
    return null
  }
  // Never succeeded on this install: the streak starts at the token's issue.
  const since = lastRefresh.lastSuccessAt ?? license.issuedAt
  if (
    !since ||
    now.getTime() - Date.parse(since) < LICENSE_REFRESH_FAILING_AFTER_MS
  ) {
    return null
  }
  return {
    kind: "refreshFailing",
    severity: "warning",
    failingSince: since,
    dedupeKey: `refreshFailing:${licenseKey}:${since}`,
  }
}

const limitNotices = (
  rows: DeploymentLimitRow[],
  licenseKey: string,
  now: Date,
): LicenseNotice[] => {
  const period = utcMonthKey(now)
  return rows.flatMap((row): LicenseNotice[] => {
    if (!row.enforced || (row.health !== "warn" && row.health !== "blocked")) {
      return []
    }
    const kind = row.health === "blocked" ? "limitBlocked" : "limitWarn"
    return [
      {
        kind,
        severity: kind === "limitBlocked" ? "critical" : "warning",
        metric: row.metric,
        used: row.used,
        limit: row.limit,
        dedupeKey: `${kind}:${licenseKey}:${row.metric}:${period}`,
      },
    ]
  })
}

/**
 * The notices for one license state, most severe first. Pure, so every state
 * and threshold is testable without a license, a DB or a clock.
 */
export const selectLicenseNotices = ({
  lastRefresh,
  license,
  limitRows,
  now,
}: LicenseNoticeInput): LicenseNotice[] => {
  const licenseKey = license.licenseId ?? "none"
  const notices: LicenseNotice[] = []
  if (license.state === "grace" && license.graceEndsAt) {
    notices.push({
      kind: "grace",
      severity: "critical",
      graceEndsAt: license.graceEndsAt,
      dedupeKey: `grace:${licenseKey}:${license.graceEndsAt}`,
    })
  }
  if (license.state === "expired") {
    notices.push({
      kind: "expired",
      severity: "critical",
      dedupeKey: `expired:${licenseKey}`,
    })
  }
  const expiring = expiringNotice(license, licenseKey, now)
  if (expiring) {
    notices.push(expiring)
  }
  const refreshFailing = refreshFailingNotice(
    license,
    lastRefresh,
    licenseKey,
    now,
  )
  if (refreshFailing) {
    notices.push(refreshFailing)
  }
  notices.push(...limitNotices(limitRows, licenseKey, now))
  const rank = (notice: LicenseNotice) =>
    notice.severity === "critical" ? 0 : 1
  return notices.sort((a, b) => rank(a) - rank(b))
}

/**
 * Current notices for platform admins. Enterprise (self-host) only. Pass
 * `limitRows` when the caller already has them (or `[]` when it wants no
 * limit notices), and `lastRefresh` likewise, to skip reading them again.
 * The last refresh is read only for a license whose refresh is watched.
 */
export const getLicenseNotices = async ({
  now = new Date(),
  limitRows,
  lastRefresh,
}: {
  now?: Date
  limitRows?: DeploymentLimitRow[]
  lastRefresh?: () => Promise<LastRefresh | null>
} = {}): Promise<LicenseNotice[]> => {
  if (!isEnterprise()) {
    return []
  }
  const [license, rows] = await Promise.all([
    getLicenseStatus(),
    limitRows ?? getDeploymentLimitRows(),
  ])
  const refresh = isRefreshWatched(license)
    ? await (lastRefresh ?? getLastLicenseRefresh)()
    : null
  return selectLicenseNotices({
    lastRefresh: refresh,
    license,
    limitRows: rows,
    now,
  })
}
