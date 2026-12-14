import type { LicenseOverview } from "@chatbotx.io/business/license/deployment"

export type LicenseViewState = LicenseOverview["license"]["state"]
type LimitRow = LicenseOverview["limits"][number]

type BadgeVariant = "secondary" | "outline" | "destructive"

/** Badge look for a license state (R1). */
export const stateTone = (
  state: LicenseViewState,
): { badgeVariant: BadgeVariant; className: string } => {
  switch (state) {
    case "valid":
      return {
        badgeVariant: "secondary",
        className:
          "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
      }
    case "grace":
      return {
        badgeVariant: "outline",
        className:
          "border-amber-500 bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300",
      }
    case "expired":
    case "invalid":
      return { badgeVariant: "destructive", className: "" }
    default:
      return { badgeVariant: "outline", className: "" }
  }
}

const HTTP_REASON = /^http_(\d{3})$/

const REFRESH_REASONS = [
  "requestFailed",
  "badBody",
  "rejectedToken",
  "superseded",
  "exception",
  "unreadable",
  "community",
  "disabled",
] as const

/** Keys under `platformAdmin.license.refreshOutcomes.reasons`. */
export type RefreshReasonKey =
  | (typeof REFRESH_REASONS)[number]
  | "http"
  | "noLicense"
  | "unknown"

export interface RefreshOutcomeLabel {
  httpStatus?: number
  /** Key under `platformAdmin.license.refreshOutcomes`. */
  key: "refreshed" | "unchanged" | "skipped" | "failed"
  reason?: RefreshReasonKey
}

const knownReason = (
  reason: string,
): reason is (typeof REFRESH_REASONS)[number] =>
  (REFRESH_REASONS as readonly string[]).includes(reason)

/**
 * Maps a recorded refresh outcome (`refreshed`, `unchanged`, `skipped`,
 * `failed:<reason>`) to translation keys; a reason this build does not know
 * becomes `unknown` rather than leaking the raw code (R3, R10).
 */
export const refreshOutcomeLabelKey = (
  outcome: string,
): RefreshOutcomeLabel => {
  if (outcome === "refreshed" || outcome === "unchanged") {
    return { key: outcome }
  }
  if (outcome === "skipped" || outcome.startsWith("skipped:")) {
    const reason = outcome.slice("skipped:".length)
    return {
      key: "skipped",
      reason: knownReason(reason) ? reason : "noLicense",
    }
  }
  if (outcome.startsWith("failed:")) {
    const reason = outcome.slice("failed:".length)
    const http = HTTP_REASON.exec(reason)
    if (http) {
      return { key: "failed", reason: "http", httpStatus: Number(http[1]) }
    }
    return {
      key: "failed",
      reason: knownReason(reason) ? reason : "unknown",
    }
  }
  return { key: "failed", reason: "unknown" }
}

export type UsageTone = "ok" | "warn" | "blocked"

export interface UsageView {
  label: UsageTone
  /** Rounded 0–100 (capped). */
  percent: number
  tone: UsageTone
}

/**
 * Progress/health view of one usage row; `null` when there is nothing to
 * measure: no license, or an unlimited limit (R5).
 */
export const usageView = (
  row: Pick<LimitRow, "health" | "limit" | "used">,
  noLicense: boolean,
): UsageView | null => {
  if (noLicense || row.limit === null || row.health === "unlimited") {
    return null
  }
  let percent: number
  if (row.limit <= 0) {
    percent = row.used > 0 ? 100 : 0
  } else {
    percent = Math.min(100, Math.round((row.used / row.limit) * 100))
  }
  return { percent, tone: row.health, label: row.health }
}

/** Contract line: lifetime, or the days that remain (R2). */
export const contractSummary = (
  license: Pick<
    LicenseOverview["license"],
    "daysRemaining" | "graceEndsAt" | "licenseEndsAt" | "state"
  >,
): {
  daysRemaining: number | null
  graceEndsAt: string | null
  lifetime: boolean
} => ({
  lifetime: license.licenseEndsAt === null && license.state !== "missing",
  daysRemaining: license.daysRemaining,
  graceEndsAt: license.state === "grace" ? license.graceEndsAt : null,
})
