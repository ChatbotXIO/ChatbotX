import { advertisingInsightReadRepository } from "@chatbotx.io/database/repositories"
import { decideStoredRange } from "../ads-analytics/stored-insights/stored-range"
import { localDateOf, shiftLocalDate } from "../ads-sync/insights/time"
import { isAdsInsightsReadEnabled } from "../ads-sync/keys"
import { logger } from "../logger"
import type { CreativeFatigue } from "./schema"

/** The one table of the fatigue rule; bump `ruleVersion` when a value changes. */
export const CREATIVE_FATIGUE_RULES = {
  ruleVersion: 1,
  windowDays: 7,
  /** Each window needs this many impressions for its CTR to mean anything. */
  minImpressions: 2000,
  /** A fall of at least this percent of the earlier CTR is "wearing out". */
  minCtrDropPercent: 30,
} as const

/** Ads per stored read: the key list is a SQL `IN`. */
const STORED_READ_AD_KEYS = 500

type Windows = CreativeFatigue["windows"]

/**
 * Two complete windows of calendar days ending yesterday in the account's
 * timezone, by local date arithmetic (a clock change never moves a boundary).
 */
export function fatigueWindowsOf(now: Date, timezone: string): Windows {
  const { windowDays } = CREATIVE_FATIGUE_RULES
  const lastTo = shiftLocalDate(localDateOf(now, timezone), -1)
  const lastFrom = shiftLocalDate(lastTo, -(windowDays - 1))
  const previousTo = shiftLocalDate(lastFrom, -1)
  return {
    last: { from: lastFrom, to: lastTo },
    previous: {
      from: shiftLocalDate(previousTo, -(windowDays - 1)),
      to: previousTo,
    },
  }
}

/** A window's stored numbers summed over a creative's ads. */
export type WindowSums = {
  clicks: number
  impressions: number
  /** Stored days of the window with no clicks or no impressions value. */
  missingDays: number
}

const ctrOf = (sums: WindowSums): number =>
  sums.impressions > 0 ? (sums.clicks / sums.impressions) * 100 : 0

type Verdict = Pick<
  CreativeFatigue,
  | "state"
  | "reason"
  | "lastCtr"
  | "previousCtr"
  | "lastImpressions"
  | "previousImpressions"
>

/**
 * The verdict over two windows. A window with a stored day that lacks clicks
 * or impressions is never turned into a CTR (a partial sum would be wrong):
 * `missingMetrics`. A day with no stored row is a day with no delivery, which
 * is a real zero.
 */
export function judgeFatigue(sums: {
  last: WindowSums
  previous: WindowSums
}): Verdict {
  const { last, previous } = sums
  if (last.missingDays > 0 || previous.missingDays > 0) {
    return {
      state: "unknown",
      reason: "missingMetrics",
      lastCtr: null,
      previousCtr: null,
      lastImpressions: null,
      previousImpressions: null,
    }
  }
  const lastCtr = ctrOf(last)
  const previousCtr = ctrOf(previous)
  const measured = {
    lastCtr,
    previousCtr,
    lastImpressions: last.impressions,
    previousImpressions: previous.impressions,
  }
  const { minImpressions, minCtrDropPercent } = CREATIVE_FATIGUE_RULES
  if (
    last.impressions < minImpressions ||
    previous.impressions < minImpressions
  ) {
    return { state: "unknown", reason: "notEnoughImpressions", ...measured }
  }
  if (previous.clicks <= 0) {
    return { state: "unknown", reason: "noBaselineClicks", ...measured }
  }
  // lastCtr <= previousCtr * (1 - drop), compared on whole counts: a fall of exactly 30 % must not be missed to float rounding.
  const isWearingOut =
    BigInt(last.clicks) * BigInt(previous.impressions) * 100n <=
    BigInt(previous.clicks) *
      BigInt(last.impressions) *
      BigInt(100 - minCtrDropPercent)
  return { state: isWearingOut ? "wearingOut" : "steady", ...measured }
}

const unknownFatigue = (input: {
  reason: NonNullable<CreativeFatigue["reason"]>
  windows: Windows
  timezone: string
  dataAsOf?: number | null
}): CreativeFatigue => ({
  state: "unknown",
  reason: input.reason,
  lastCtr: null,
  previousCtr: null,
  lastImpressions: null,
  previousImpressions: null,
  windows: input.windows,
  accountTimezone: input.timezone,
  dataAsOf: input.dataAsOf ?? null,
  ruleVersion: CREATIVE_FATIGUE_RULES.ruleVersion,
})

const toNumber = (text: string | null): number =>
  text === null ? 0 : Number(text)

type StoredWindowRow = Awaited<
  ReturnType<typeof advertisingInsightReadRepository.sumDailyCtrWindows>
>[number]

const addWindow = (
  total: WindowSums,
  part: { clicks: string | null; impressions: string | null; missing: number },
): WindowSums => ({
  clicks: total.clicks + toNumber(part.clicks),
  impressions: total.impressions + toNumber(part.impressions),
  missingDays: total.missingDays + part.missing,
})

const NO_SUMS: WindowSums = { clicks: 0, impressions: 0, missingDays: 0 }

/** A creative's windows: the sum over its ads' stored rows. */
function sumsOfCreative(
  adKeys: readonly string[],
  rowsByAd: ReadonlyMap<string, StoredWindowRow>,
) {
  let last = NO_SUMS
  let previous = NO_SUMS
  for (const adKey of adKeys) {
    const row = rowsByAd.get(adKey)
    if (!row) {
      continue
    }
    last = addWindow(last, {
      clicks: row.lastClicks,
      impressions: row.lastImpressions,
      missing: row.lastMissing,
    })
    previous = addWindow(previous, {
      clicks: row.previousClicks,
      impressions: row.previousImpressions,
      missing: row.previousMissing,
    })
  }
  return { last, previous }
}

/**
 * The fatigue of each creative, from our stored daily numbers of its scoped
 * ads only (never a live Meta read). Usable only when `decideStoredRange` says
 * both windows are covered for the current metric set and the account's
 * timezone, and the stored days are not late; anything else is `unknown` with
 * the reason. A store failure is `unknown` too: a card never fails for it.
 */
export async function readCreativeFatigue(input: {
  workspaceId: string
  adAccountId: string
  /** The timezone of the ad account as the sources list it, used when no stored state tells it. */
  accountTimezone: string
  /** The scoped ads' Meta ids of each creative on the page. */
  adKeysByCreative: ReadonlyMap<string, readonly string[]>
  now?: Date
}): Promise<Map<string, CreativeFatigue>> {
  const now = input.now ?? new Date()
  const creativeIds = [...input.adKeysByCreative.keys()]
  const fallback = (
    reason: NonNullable<CreativeFatigue["reason"]>,
    timezone: string,
    dataAsOf?: number | null,
  ) => {
    const windows = fatigueWindowsOf(now, timezone)
    return new Map(
      creativeIds.map((creativeId) => [
        creativeId,
        unknownFatigue({ reason, windows, timezone, dataAsOf }),
      ]),
    )
  }
  if (!isAdsInsightsReadEnabled()) {
    return fallback("notCovered", input.accountTimezone)
  }
  try {
    const states = await advertisingInsightReadRepository.findDailyAdReadStates(
      {
        workspaceId: input.workspaceId,
        network: "meta",
        accountKeys: [input.adAccountId],
      },
    )
    const state = states.get(input.adAccountId)
    const timezone = state?.coverage?.accountTimezone ?? input.accountTimezone
    const windows = fatigueWindowsOf(now, timezone)
    if (!state) {
      return fallback("notCovered", timezone)
    }
    const decision = decideStoredRange({
      state: {
        accountTimezone: state.account.timezone,
        isActive: state.account.isActive,
        coverage: state.coverage,
        cadenceMinutes: state.cadenceMinutes,
      },
      range: { from: windows.previous.from, to: windows.last.to },
      now,
    })
    if (!decision.usable) {
      return fallback("notCovered", timezone)
    }
    const dataAsOf = decision.dataAsOf?.getTime() ?? null
    if (decision.isDelayed) {
      return fallback("stale", timezone, dataAsOf)
    }
    const adKeys = [...input.adKeysByCreative.values()].flat()
    const rowsByAd = new Map<string, StoredWindowRow>()
    for (let i = 0; i < adKeys.length; i += STORED_READ_AD_KEYS) {
      const rows = await advertisingInsightReadRepository.sumDailyCtrWindows({
        workspaceId: input.workspaceId,
        advertisingAccountId: state.account.id,
        fromAt: decision.fromAt,
        toAt: decision.toAt,
        fromDate: windows.previous.from,
        toDate: windows.last.to,
        lastFromDate: windows.last.from,
        entityKeys: adKeys.slice(i, i + STORED_READ_AD_KEYS),
      })
      for (const row of rows) {
        rowsByAd.set(row.entityKey, row)
      }
    }
    return new Map(
      creativeIds.map((creativeId) => [
        creativeId,
        {
          ...judgeFatigue(
            sumsOfCreative(
              input.adKeysByCreative.get(creativeId) ?? [],
              rowsByAd,
            ),
          ),
          windows,
          accountTimezone: timezone,
          dataAsOf,
          ruleVersion: CREATIVE_FATIGUE_RULES.ruleVersion,
        },
      ]),
    )
  } catch (err) {
    logger.warn(
      { err, workspaceId: input.workspaceId },
      "Creative fatigue could not be read",
    )
    return fallback("notCovered", input.accountTimezone)
  }
}
