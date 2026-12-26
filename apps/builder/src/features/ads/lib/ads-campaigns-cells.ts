import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import type { AdvertisingEntityStatus } from "@chatbotx.io/database/partials"

type Settings = NonNullable<CampaignTreeRow["settings"]>

/** The translation key of each neutral status; one the page cannot tell apart reads "Unknown". */
const STATUS_KEYS = {
  active: "ads.performance.status.active",
  paused: "ads.performance.status.paused",
  inReview: "ads.performance.status.inReview",
  rejected: "ads.performance.status.rejected",
  withIssues: "ads.performance.status.withIssues",
  archived: "ads.performance.status.archived",
  deleted: "ads.performance.status.deleted",
  disabled: "ads.performance.status.unknown",
  closed: "ads.performance.status.unknown",
  unlisted: "ads.campaigns.status.unlisted",
  other: "ads.performance.status.unknown",
} as const satisfies Record<AdvertisingEntityStatus, string>

/**
 * The status the row shows: an object we no longer find is "no longer
 * listed", whatever status it had when it was last seen (it may be archived or
 * deleted at the network, which absence alone does not say); "deleted" is only
 * the network's own word.
 */
export const statusKeyOf = (
  row: Pick<CampaignTreeRow, "presence" | "status">,
) =>
  row.presence === "unlisted" ? STATUS_KEYS.unlisted : STATUS_KEYS[row.status]

/** Badge colours by what a seller should notice: trouble stands out, "no longer listed" is quiet. */
export const statusToneOf = (
  row: Pick<CampaignTreeRow, "presence" | "status">,
): "good" | "warning" | "bad" | "quiet" => {
  if (row.presence === "unlisted" || row.presence === "deleted") {
    return "quiet"
  }
  switch (row.status) {
    case "active":
      return "good"
    case "rejected":
    case "withIssues":
      return "bad"
    case "inReview":
      return "warning"
    default:
      return "quiet"
  }
}

export type BudgetCell =
  | { kind: "none" }
  | { kind: "daily" | "lifetime"; amount: number; currency: string | null }
  | {
      kind: "shared"
      amount: number | null
      currency: string | null
      count: number | null
    }

/** The budget as the row carries it: daily, total or shared; an ad has none of its own. */
export function budgetCellOf(
  settings: Settings,
  accountCurrency: string | null,
): BudgetCell {
  const currency = settings.budgetCurrency ?? accountCurrency
  switch (settings.budgetKind) {
    case "shared":
      return {
        kind: "shared",
        amount:
          settings.dailyBudget === null ? null : Number(settings.dailyBudget),
        currency,
        count: settings.sharedByCount,
      }
    case "daily":
      return { kind: "daily", amount: Number(settings.dailyBudget), currency }
    case "lifetime":
      return {
        kind: "lifetime",
        amount: Number(settings.lifetimeBudget),
        currency,
      }
    case "none":
      return { kind: "none" }
    default:
      return settings.budgetKind satisfies never
  }
}

export type ScheduleCell =
  | { kind: "none" }
  | { kind: "range"; startAt: Date; endAt: Date | null }

/**
 * Some networks and levels never store a schedule (Meta campaigns, Google ad
 * groups, TikTok objects): no start is "none set, or not reported", never a
 * sync problem. A start with no end is a schedule with no end date.
 */
export function scheduleCellOf(settings: Settings): ScheduleCell {
  if (settings.startAt === null) {
    return { kind: "none" }
  }
  return {
    kind: "range",
    startAt: new Date(settings.startAt),
    endAt: settings.endAt === null ? null : new Date(settings.endAt),
  }
}

/** A time zone the browser knows, else none (dates then follow the browser). */
export function validTimeZone(timeZone: string | null): string | undefined {
  if (timeZone === null) {
    return
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone })
    return timeZone
  } catch {
    return
  }
}

export type TreeLevelChoice = CampaignTreeRow["level"]

/** The level an open row lists; an ad has none. */
export const childLevelOf = (
  level: TreeLevelChoice,
): Exclude<TreeLevelChoice, "campaign"> | null => {
  switch (level) {
    case "campaign":
      return "adSet"
    case "adSet":
      return "ad"
    case "ad":
      return null
    default:
      return level satisfies never
  }
}

/** How many rows opening this one lists. */
export const childTotalOf = (row: CampaignTreeRow): number => {
  if (row.childCounts === null) {
    return 0
  }
  return row.level === "campaign" ? row.childCounts.adSets : row.childCounts.ads
}

/**
 * Review verdicts as the networks send them: Meta's review `effective_status`
 * values (`PENDING_REVIEW`, `PREAPPROVED`, `DISAPPROVED`) and Google's
 * `PolicyApprovalStatus` (`APPROVED`, `APPROVED_LIMITED`, `AREA_OF_INTEREST_ONLY`,
 * `DISAPPROVED`). Anything else is shown as "Other", the raw value on hover.
 */
const REVIEW_KEYS = {
  APPROVED: "ads.campaigns.review.approved",
  PENDING_REVIEW: "ads.campaigns.review.inReview",
  PREAPPROVED: "ads.campaigns.review.inReview",
  DISAPPROVED: "ads.campaigns.review.rejected",
  APPROVED_LIMITED: "ads.campaigns.review.limited",
  AREA_OF_INTEREST_ONLY: "ads.campaigns.review.limited",
} as const satisfies Record<string, string>

/** Meta `bid_strategy` values (campaign budget optimization and ad sets). */
const BID_STRATEGY_KEYS = {
  LOWEST_COST_WITHOUT_CAP: "ads.campaigns.bid.lowestCost",
  LOWEST_COST_WITH_BID_CAP: "ads.campaigns.bid.bidCap",
  COST_CAP: "ads.campaigns.bid.costCap",
  LOWEST_COST_WITH_MIN_ROAS: "ads.campaigns.bid.minRoas",
} as const satisfies Record<string, string>

const isKnown = <Map extends object>(
  map: Map,
  value: string,
): value is Extract<keyof Map, string> => Object.hasOwn(map, value)

/** The label key of a known review verdict, else null. */
export const reviewKeyOf = (reviewStatus: string) =>
  isKnown(REVIEW_KEYS, reviewStatus) ? REVIEW_KEYS[reviewStatus] : null

/** The label key of a known bid strategy, else null. */
export const bidStrategyKeyOf = (bidStrategy: string) =>
  isKnown(BID_STRATEGY_KEYS, bidStrategy)
    ? BID_STRATEGY_KEYS[bidStrategy]
    : null
