import {
  advertisingInsightReadRepository,
  type DailyAdReadState,
  type StoredDailyRange,
} from "@chatbotx.io/database/repositories"
import type {
  FacebookAccountInsight,
  FacebookReportingAdInsight,
} from "@chatbotx.io/integration-facebook-ads"
import { isAdsInsightsReadEnabled } from "../../ads-sync/keys"
import { logger } from "../../logger"
import { decideStoredRange } from "./stored-range"

/** What a range sums to for one ad (or for the whole account): NULL = no stored day had the number. */
export type StoredAdSums = {
  spend: number | null
  impressions: number | null
  clicksAll: number | null
  linkClicks: number | null
  messagingConversationsStarted: number | null
  newMessagingConversations: number | null
  leads: number | null
  purchases: number | null
  purchaseValue: number | null
  comments: number | null
}

/** What an ad has before any stored day: nothing known. */
export const NO_STORED_SUMS: StoredAdSums = {
  spend: null,
  impressions: null,
  clicksAll: null,
  linkClicks: null,
  messagingConversationsStarted: null,
  newMessagingConversations: null,
  leads: null,
  purchases: null,
  purchaseValue: null,
  comments: null,
}

const SUM_KEYS = [
  "spend",
  "impressions",
  "clicksAll",
  "linkClicks",
  "messagingConversationsStarted",
  "newMessagingConversations",
  "leads",
  "purchases",
  "purchaseValue",
  "comments",
] as const satisfies readonly (keyof StoredAdSums)[]

type SumRow = Record<(typeof SUM_KEYS)[number], string | null>

const toNumberOrNull = (text: string | null): number | null =>
  text === null ? null : Number(text)

const toSums = (row: SumRow): StoredAdSums => ({
  spend: toNumberOrNull(row.spend),
  impressions: toNumberOrNull(row.impressions),
  clicksAll: toNumberOrNull(row.clicksAll),
  linkClicks: toNumberOrNull(row.linkClicks),
  messagingConversationsStarted: toNumberOrNull(
    row.messagingConversationsStarted,
  ),
  newMessagingConversations: toNumberOrNull(row.newMessagingConversations),
  leads: toNumberOrNull(row.leads),
  purchases: toNumberOrNull(row.purchases),
  purchaseValue: toNumberOrNull(row.purchaseValue),
  comments: toNumberOrNull(row.comments),
})

/** The sum of the values the ads reported; NULL when none did. */
const addNullable = (a: number | null, b: number | null): number | null => {
  if (a === null || b === null) {
    return a ?? b
  }
  return a + b
}

export const sumAdSums = (rows: readonly StoredAdSums[]): StoredAdSums => {
  const total = Object.fromEntries(SUM_KEYS.map((key) => [key, null])) as {
    -readonly [K in keyof StoredAdSums]: StoredAdSums[K]
  }
  for (const row of rows) {
    for (const key of SUM_KEYS) {
      total[key] = addNullable(total[key], row[key])
    }
  }
  return total
}

/** Reach and frequency of an entity over the whole range, read live (never summed from days). */
export type RangeReach = { reach: number | null; frequency: number | null }

/**
 * The numbers of one entity in the shape Meta's reporting read returns, so the
 * report's rows and totals are built by the same code whether the numbers were
 * stored or read live. The ratios are recomputed from the sums in Meta's units
 * (`ctr` in percent, `cpm` per 1000 impressions, ROAS = value / spend); reach
 * and frequency are the live range-unique ones, null when not read.
 */
function toReportingMetrics(sums: StoredAdSums, reach: RangeReach | undefined) {
  const { spend, impressions, clicksAll, linkClicks, purchaseValue } = sums
  return {
    // The three numbers every row has (0 when the network sent none).
    spend: spend ?? 0,
    impressions: impressions ?? 0,
    clicks: clicksAll ?? 0,
    reach: reach?.reach ?? null,
    frequency: reach?.frequency ?? null,
    // A ratio of a number the network did not send is unknown, never 0.
    ctr: ratioOf(clicksAll, impressions, 100),
    cpc: ratioOf(spend, clicksAll),
    cpm: ratioOf(spend, impressions, 1000),
    linkClicks,
    linkCtr: ratioOf(linkClicks, impressions, 100),
    linkCpc: ratioOf(spend, linkClicks),
    conversationsStarted: sums.messagingConversationsStarted,
    newMessagingConversations: sums.newMessagingConversations,
    leads: sums.leads,
    purchases: sums.purchases,
    purchaseValue,
    purchaseRoas: ratioOf(purchaseValue, spend),
    comments: sums.comments,
  }
}

/** `numerator / denominator * scale`; null when either is unknown or the denominator is not above 0. */
function ratioOf(
  numerator: number | null,
  denominator: number | null,
  scale = 1,
): number | null {
  if (numerator === null || denominator === null || denominator <= 0) {
    return null
  }
  return (numerator / denominator) * scale
}

export const toAdInsight = (
  adId: string,
  sums: StoredAdSums,
  reach: RangeReach | undefined,
): FacebookReportingAdInsight => ({
  ad_id: adId,
  ...toReportingMetrics(sums, reach),
})

export const toAccountInsight = (
  sums: StoredAdSums,
  reach: RangeReach | undefined,
): FacebookAccountInsight => toReportingMetrics(sums, reach)

/** The account's stored delivery numbers for a range and where they come from. */
export type StoredAdRead = {
  sumsByAdId: Map<string, StoredAdSums>
  /** Sum over every ad of the account (the account totals; ads that no longer exist included). */
  totals: StoredAdSums | null
  /** When the days of the range were last read (epoch ms); null when every day is final. */
  dataAsOf: number | null
  isDelayed: boolean
}

type StoredReadInput = {
  workspaceId: string
  /** The network's account id (`act_...`). */
  accountKey: string
  /** Account-local days, both included. */
  range: { from: string; to: string }
  now?: Date
}

const decisionOf = (
  state: DailyAdReadState,
  range: { from: string; to: string },
  now: Date,
) =>
  decideStoredRange({
    state: {
      accountTimezone: state.account.timezone,
      isActive: state.account.isActive,
      coverage: state.coverage,
      cadenceMinutes: state.cadenceMinutes,
    },
    range,
    now,
  })

/** Which accounts of one report the store answers, decided once before the cache lookup and enforced by the build. */
export type StoredReadPlan = {
  /** Goes into the report's cache key: a cached report is never served for another read mode (switch off, coverage lost or gained). */
  key: string
  /** The network's account ids the build may read from the store; every other account is read live. */
  storedAccountKeys: ReadonlySet<string>
}

/** Nothing is stored: the switch is off, or the store could not be asked (a failed plan has its own key, so no stored snapshot is ever served or kept under it). */
const livePlan = (key: "off" | "unplanned"): StoredReadPlan => ({
  key,
  storedAccountKeys: new Set(),
})

export async function storedReadPlanOf(input: {
  workspaceId: string
  accountKeys: readonly string[]
  range: { from: string; to: string }
  now?: Date
}): Promise<StoredReadPlan> {
  const { workspaceId, accountKeys, range } = input
  if (!isAdsInsightsReadEnabled()) {
    return livePlan("off")
  }
  try {
    const states = await advertisingInsightReadRepository.findDailyAdReadStates(
      { workspaceId, network: "meta", accountKeys },
    )
    const now = input.now ?? new Date()
    const sortedKeys = [...accountKeys].sort()
    const storedAccountKeys = new Set(
      sortedKeys.filter((key) => {
        const state = states.get(key)
        return state !== undefined && decisionOf(state, range, now).usable
      }),
    )
    return {
      key: sortedKeys
        .map((key) => `${key}:${storedAccountKeys.has(key) ? "s" : "l"}`)
        .join(","),
      storedAccountKeys,
    }
  } catch (err) {
    logger.warn({ err, workspaceId }, "Stored read plan could not be made")
    return livePlan("unplanned")
  }
}

/**
 * The stored range of a Meta account a report may read, or null when it must
 * read the network (switch off, no complete coverage of the range, an inactive
 * or unknown account, or a store failure: the live path is always the
 * fallback, never an error). `read` runs only once the range is covered.
 */
async function withStoredRange<T>(
  input: StoredReadInput,
  read: (query: StoredDailyRange) => Promise<T>,
): Promise<{ value: T; dataAsOf: number | null; isDelayed: boolean } | null> {
  if (!isAdsInsightsReadEnabled()) {
    return null
  }
  const { workspaceId, accountKey, range } = input
  try {
    const states = await advertisingInsightReadRepository.findDailyAdReadStates(
      { workspaceId, network: "meta", accountKeys: [accountKey] },
    )
    const state = states.get(accountKey)
    if (!state) {
      return null
    }
    const decision = decisionOf(state, range, input.now ?? new Date())
    if (!decision.usable) {
      return null
    }
    const value = await read({
      workspaceId,
      advertisingAccountId: state.account.id,
      fromAt: decision.fromAt,
      toAt: decision.toAt,
      fromDate: range.from,
      toDate: range.to,
    })
    return {
      value,
      dataAsOf: decision.dataAsOf?.getTime() ?? null,
      isDelayed: decision.isDelayed,
    }
  } catch (err) {
    logger.warn({ err, workspaceId }, "Stored ad insights could not be read")
    return null
  }
}

/** The stored daily ad numbers of one Meta account over `range`, summed per ad, or null when the report must read the network. */
export async function readStoredAdRange(
  input: StoredReadInput,
): Promise<StoredAdRead | null> {
  const stored = await withStoredRange(input, (query) =>
    advertisingInsightReadRepository.sumDailyByEntity(query),
  )
  if (!stored) {
    return null
  }
  const sumsByAdId = new Map(
    stored.value.map((row) => [row.entityKey, toSums(row)]),
  )
  return {
    sumsByAdId,
    totals: sumsByAdId.size > 0 ? sumAdSums([...sumsByAdId.values()]) : null,
    dataAsOf: stored.dataAsOf,
    isDelayed: stored.isDelayed,
  }
}

export type StoredDailySpend = {
  spendByDate: Map<string, number>
  dataAsOf: number | null
  isDelayed: boolean
}

/** The stored spend per account-local day of one Meta account over `range` (the Overview chart), or null when the network must be read. */
export async function readStoredDailySpend(
  input: StoredReadInput,
): Promise<StoredDailySpend | null> {
  const stored = await withStoredRange(input, (query) =>
    advertisingInsightReadRepository.sumDailySpendByDay(query),
  )
  if (!stored) {
    return null
  }
  return {
    spendByDate: new Map(
      stored.value.flatMap((row) =>
        row.spend === null ? [] : [[row.localDate, Number(row.spend)] as const],
      ),
    ),
    dataAsOf: stored.dataAsOf,
    isDelayed: stored.isDelayed,
  }
}
