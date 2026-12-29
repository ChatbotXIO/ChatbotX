import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import type {
  NotRunningReasonCode,
  NotRunningSeverity,
  NotRunningSourceLevel,
} from "@chatbotx.io/business/ads-not-running/schema"
import type { AdvertisingNetwork } from "@chatbotx.io/database/partials"

/** What to tell the person to do, by cause: several causes share one piece of advice. */
const ACTION_KEYS = {
  switchOn: "ads.notRunning.action.switchOn",
  fixReview: "ads.notRunning.action.fixReview",
  waitReview: "ads.notRunning.action.waitReview",
  details: "ads.notRunning.action.details",
  billing: "ads.notRunning.action.billing",
  account: "ads.notRunning.action.account",
  balance: "ads.notRunning.action.balance",
  reconnect: "ads.notRunning.action.reconnect",
  schedule: "ads.notRunning.action.schedule",
  budget: "ads.notRunning.action.budget",
  deleted: "ads.notRunning.action.deleted",
  archived: "ads.notRunning.action.archived",
  unlisted: "ads.notRunning.action.unlisted",
  learning: "ads.notRunning.action.learning",
  sync: "ads.notRunning.action.sync",
} as const

/** The title and the advice of each reason (plain wording: no network word reaches the screen). */
export const NOT_RUNNING_REASON_KEYS = {
  deleted: {
    title: "ads.notRunning.reason.deleted",
    action: ACTION_KEYS.deleted,
  },
  archived: {
    title: "ads.notRunning.reason.archived",
    action: ACTION_KEYS.archived,
  },
  unlisted: {
    title: "ads.notRunning.reason.unlisted",
    action: ACTION_KEYS.unlisted,
  },
  switchedOff: {
    title: "ads.notRunning.reason.switchedOff",
    action: ACTION_KEYS.switchOn,
  },
  pausedAbove: {
    title: "ads.notRunning.reason.pausedAbove",
    action: ACTION_KEYS.switchOn,
  },
  childrenOff: {
    title: "ads.notRunning.reason.childrenOff",
    action: ACTION_KEYS.switchOn,
  },
  rejected: {
    title: "ads.notRunning.reason.rejected",
    action: ACTION_KEYS.fixReview,
  },
  inReview: {
    title: "ads.notRunning.reason.inReview",
    action: ACTION_KEYS.waitReview,
  },
  partlyApproved: {
    title: "ads.notRunning.reason.partlyApproved",
    action: ACTION_KEYS.fixReview,
  },
  hasIssues: {
    title: "ads.notRunning.reason.hasIssues",
    action: ACTION_KEYS.details,
  },
  billingInfoMissing: {
    title: "ads.notRunning.reason.billingInfoMissing",
    action: ACTION_KEYS.billing,
  },
  accountDisabled: {
    title: "ads.notRunning.reason.accountDisabled",
    action: ACTION_KEYS.account,
  },
  accountClosed: {
    title: "ads.notRunning.reason.accountClosed",
    action: ACTION_KEYS.account,
  },
  accessLost: {
    title: "ads.notRunning.reason.accessLost",
    action: ACTION_KEYS.reconnect,
  },
  balanceTooLow: {
    title: "ads.notRunning.reason.balanceTooLow",
    action: ACTION_KEYS.balance,
  },
  notStarted: {
    title: "ads.notRunning.reason.notStarted",
    action: ACTION_KEYS.schedule,
  },
  ended: { title: "ads.notRunning.reason.ended", action: ACTION_KEYS.schedule },
  budgetUsedUp: {
    title: "ads.notRunning.reason.budgetUsedUp",
    action: ACTION_KEYS.budget,
  },
  learning: {
    title: "ads.notRunning.reason.learning",
    action: ACTION_KEYS.learning,
  },
  budgetLimited: {
    title: "ads.notRunning.reason.budgetLimited",
    action: ACTION_KEYS.budget,
  },
  syncStale: {
    title: "ads.notRunning.reason.syncStale",
    action: ACTION_KEYS.sync,
  },
  noStoredDetail: {
    title: "ads.notRunning.reason.noStoredDetail",
    action: ACTION_KEYS.details,
  },
} as const satisfies Record<
  NotRunningReasonCode,
  { title: string; action: string }
>

export const NOT_RUNNING_SEVERITY_KEYS = {
  blocking: "ads.notRunning.severity.blocking",
  warning: "ads.notRunning.severity.warning",
  info: "ads.notRunning.severity.info",
} as const satisfies Record<NotRunningSeverity, string>

/** The label of where a reason comes from; a Google ad set is an ad group. */
export const notRunningSourceKeyOf = (
  level: NotRunningSourceLevel,
  network: AdvertisingNetwork,
) => {
  if (level === "adSet") {
    return network === "google"
      ? "ads.notRunning.source.adGroup"
      : "ads.notRunning.source.adSet"
  }
  return `ads.notRunning.source.${level}` as const
}

/** Dates that explain a reason: only these two carry one. */
export const isDatedNotRunningReason = (code: NotRunningReasonCode) =>
  code === "notStarted" || code === "ended"

/** Account states that stop its ads whatever their own status says. */
const ACCOUNT_STATUSES_THAT_STOP: ReadonlySet<string> = new Set([
  "disabled",
  "closed",
  "rejected",
  "withIssues",
  "inReview",
])

/**
 * Rows that are worth the "Why not running?" entry: not active, not listed any
 * more, an account we lost or that cannot deliver, or a schedule that has not
 * started or has ended.
 * The panel itself reads the whole chain (parents, account, sync).
 */
export function isWorthExplaining(
  row: Pick<CampaignTreeRow, "status" | "presence" | "settings" | "account">,
  now: Date,
): boolean {
  if (
    row.status !== "active" ||
    row.presence !== "listed" ||
    row.account.lifecycle === "accessLost" ||
    ACCOUNT_STATUSES_THAT_STOP.has(row.account.status)
  ) {
    return true
  }
  const startAt = row.settings?.startAt ? new Date(row.settings.startAt) : null
  const endAt = row.settings?.endAt ? new Date(row.settings.endAt) : null
  return (
    (startAt !== null && startAt.getTime() > now.getTime()) ||
    (endAt !== null && endAt.getTime() <= now.getTime())
  )
}
