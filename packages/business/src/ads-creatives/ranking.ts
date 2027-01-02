import { toUnits } from "../ads-attribution/time-report-orders"
import type { AdsCreative } from "./schema"

/** What the seller can rank creatives by. Reach and frequency are never added up, so they are not here. */
export const CREATIVE_SORT_KEYS = [
  "spend",
  "impressions",
  "ctr",
  "linkCtr",
  "cpc",
  "cpm",
  "conversations",
  "costPerConversation",
  "closedOrders",
  "revenue",
  "messagingConversationsStarted",
] as const
export type CreativeSortKey = (typeof CREATIVE_SORT_KEYS)[number]

/** A ratio over too few impressions says nothing: below this a creative is not ranked by a ratio key. */
export const CREATIVE_RANK_MIN_IMPRESSIONS = 1000

type RankingRule = {
  /** The direction that puts the best creative first: cost keys ascending, the rest descending. */
  bestFirst: "asc" | "desc"
  /** Ratio keys rank only creatives with at least this many impressions in the range; additive keys have no rule. */
  minImpressions: number | null
}

const ADDITIVE = { bestFirst: "desc", minImpressions: null } as const
const RATE = {
  bestFirst: "desc",
  minImpressions: CREATIVE_RANK_MIN_IMPRESSIONS,
} as const
const COST = {
  bestFirst: "asc",
  minImpressions: CREATIVE_RANK_MIN_IMPRESSIONS,
} as const

/** The one table of the ranking rules: the UI shows the threshold from the response, never its own copy. */
export const CREATIVE_RANKING_RULES: Readonly<
  Record<CreativeSortKey, RankingRule>
> = {
  spend: ADDITIVE,
  impressions: ADDITIVE,
  conversations: ADDITIVE,
  closedOrders: ADDITIVE,
  revenue: ADDITIVE,
  messagingConversationsStarted: ADDITIVE,
  ctr: RATE,
  linkCtr: RATE,
  cpc: COST,
  cpm: COST,
  costPerConversation: COST,
}

export const RANK_REASON_NOT_ENOUGH_DATA = "notEnoughData"
export const RANK_REASON_NO_VALUE = "noValue"
export const RANK_REASONS = [
  RANK_REASON_NOT_ENOUGH_DATA,
  RANK_REASON_NO_VALUE,
] as const
export type RankReason = (typeof RANK_REASONS)[number]

type Rankable = Pick<AdsCreative, "creativeId" | "metrics" | "ours">

const sortValueOf = (
  creative: Rankable,
  key: CreativeSortKey,
  currency: string | undefined,
): number | bigint | null => {
  switch (key) {
    case "conversations":
    case "closedOrders":
      return creative.ours[key]
    case "costPerConversation":
      return creative.ours.costPerConversation.value
    case "revenue": {
      const entry = creative.ours.revenueByCurrency?.find(
        (revenue) => revenue.currency === currency,
      )
      return entry ? toUnits(entry.amount) : null
    }
    default:
      return creative.metrics[key]
  }
}

/**
 * Whether a creative is ranked by `key`, and why not: a creative with no value
 * for the key is `noValue`; one with a value but too few impressions for a
 * ratio key is `notEnoughData`. The one rule the order and the response share.
 */
const rankOf = (
  creative: Pick<Rankable, "metrics">,
  key: CreativeSortKey,
  value: number | bigint | null,
): { rankEligible: boolean; rankReason: RankReason | null } => {
  if (value === null) {
    return { rankEligible: false, rankReason: RANK_REASON_NO_VALUE }
  }
  const { minImpressions } = CREATIVE_RANKING_RULES[key]
  const isEligible =
    minImpressions === null || creative.metrics.impressions >= minImpressions
  return {
    rankEligible: isEligible,
    rankReason: isEligible ? null : RANK_REASON_NOT_ENOUGH_DATA,
  }
}

const compare = (
  a: number | bigint | string,
  b: number | bigint | string,
): number => {
  if (a === b) {
    return 0
  }
  return a < b ? -1 : 1
}

/** Ranked first, then the creatives with too few impressions, then those with no value. */
const tierOf = (rank: ReturnType<typeof rankOf>): number => {
  if (rank.rankReason === RANK_REASON_NO_VALUE) {
    return 2
  }
  return rank.rankEligible ? 0 : 1
}

/**
 * Every creative in rank order. Ranked creatives (`rankEligible`: a value and
 * enough impressions for the key) come first in the chosen direction, then the creatives
 * with too few impressions (same direction), then those with no value; a tie
 * is broken by `creativeId`, so the order never moves between pages.
 */
export function rankCreatives<T extends Rankable>(
  creatives: readonly T[],
  input: {
    sortBy: CreativeSortKey
    sortDirection: "asc" | "desc"
    sortCurrency: string | undefined
  },
): (T & { rankEligible: boolean; rankReason: RankReason | null })[] {
  const direction = input.sortDirection === "asc" ? 1 : -1
  return creatives
    .map((creative) => {
      const value = sortValueOf(creative, input.sortBy, input.sortCurrency)
      const rank = rankOf(creative, input.sortBy, value)
      const tier = tierOf(rank)
      return { creative: { ...creative, ...rank }, value, tier }
    })
    .sort((a, b) => {
      if (a.tier !== b.tier) {
        return a.tier - b.tier
      }
      if (a.value !== null && b.value !== null && a.value !== b.value) {
        return direction * compare(a.value, b.value)
      }
      return compare(a.creative.creativeId, b.creative.creativeId)
    })
    .map((entry) => entry.creative)
}
