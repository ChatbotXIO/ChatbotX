import {
  DEFAULT_SPEND_WARNING_RATIO,
  exceedsRatio,
  maximumOf,
  parseAmount,
  parseRatio,
  type SpendGuardSettings,
} from "./spend-guard"

/**
 * The committed daily exposure the activation guard (and the create guard)
 * judges, in the currency's smallest unit, exact (no float). A resource is a
 * BUDGET resource: a campaign's own budget, an ad set's, or a Google budget
 * shared by several campaigns (counted once). `identity` is unique across
 * networks and accounts, so a resource seen in the inventory, in a commitment
 * and in the call itself is one resource.
 */
export type ExposureResource = {
  identity: string
  dailyMinor: bigint
}

export type ExposureVerdict = {
  refused: "aboveMaximum" | "maximumUnverifiable" | null
  /** More money is committed than the account's own baseline justifies: needs a confirmation. */
  warning: boolean
  /** Everything ChatbotX committed in the window plus this call, each resource once. */
  windowTotalMinor: bigint
  /** What would be switched on after this call, each resource once. */
  committedAfterMinor: bigint
  /** What the warning compares with: the larger of the 7-day average spend and the live total now. */
  baselineMinor: bigint
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Each resource once; when two reads disagree about its amount the larger counts (the stricter reading). */
export function distinctResources(
  resources: readonly ExposureResource[],
): Map<string, bigint> {
  const distinct = new Map<string, bigint>()
  for (const { identity, dailyMinor } of resources) {
    const known = distinct.get(identity)
    if (known === undefined || dailyMinor > known) {
      distinct.set(identity, dailyMinor)
    }
  }
  return distinct
}

const totalOf = (distinct: ReadonlyMap<string, bigint>): bigint => {
  let total = 0n
  for (const amount of distinct.values()) {
    total += amount
  }
  return total
}

export type DailyEquivalent =
  | { kind: "none" }
  | { kind: "unverifiable" }
  | { kind: "ok"; minor: bigint }

/**
 * A budget in daily terms. A daily budget as it is. A lifetime budget: what is
 * left to spend over the whole days left, rounded UP (never under-counted); a
 * past or same-day end counts as one day (the whole rest on one day); an
 * unknown end cannot be brought to daily terms.
 */
export function dailyEquivalent(input: {
  decimals: number
  period: "daily" | "lifetime" | null
  amount: string | null
  /** Whole active days left (at least 1); null when the end is unknown. */
  daysLeft: number | null
  /** What a lifetime budget already spent; null counts as none (the stricter reading). */
  spent: string | null
}): DailyEquivalent {
  if (input.period === null || input.amount === null) {
    return { kind: "none" }
  }
  const amount = parseAmount(input.amount, input.decimals)
  if (amount === null) {
    return { kind: "unverifiable" }
  }
  if (input.period === "daily") {
    return { kind: "ok", minor: amount }
  }
  if (input.daysLeft === null) {
    return { kind: "unverifiable" }
  }
  const spent =
    input.spent === null ? 0n : (parseAmount(input.spent, input.decimals) ?? 0n)
  const toSpend = amount > spent ? amount - spent : 0n
  const days = BigInt(Math.max(1, input.daysLeft))
  return { kind: "ok", minor: (toSpend + days - 1n) / days }
}

/** Whole days from `now` to `endAt`, at least 1; null when there is no end. */
export function wholeDaysLeft(endAt: Date | null, now: Date): number | null {
  if (endAt === null) {
    return null
  }
  return Math.max(1, Math.ceil((endAt.getTime() - now.getTime()) / DAY_MS))
}

/**
 * The verdict on a currency. HARD (nobody can confirm past it): one resource of
 * this call above the enforced maximum, or everything committed in the window
 * plus this call above it (ten small ads cannot get past a per-object check).
 * WARNING (needs a confirmation): the switched-on total after this call is
 * above the warning ratio times the account's baseline; no baseline = no
 * warning (the hard limit alone applies).
 */
export function judgeCommittedExposure(input: {
  currency: string
  decimals: number
  settings: SpendGuardSettings
  /** Resources switched on now (the inventory). */
  live: readonly ExposureResource[]
  /** Resources this call switches on. */
  newlyOn: readonly ExposureResource[]
  /** Commitments of the window (reserved or counted, not released). */
  window: readonly ExposureResource[]
  /** The 7-day average daily spend, minor units; null when unknown. */
  averageDailySpendMinor: bigint | null
  /** A resource of this call could not be brought to daily terms. */
  hasUnverifiable: boolean
}): ExposureVerdict {
  const liveDistinct = distinctResources(input.live)
  const newlyDistinct = distinctResources(
    input.newlyOn.filter((resource) => !liveDistinct.has(resource.identity)),
  )
  const windowDistinct = distinctResources([...input.newlyOn, ...input.window])
  const afterDistinct = distinctResources([...input.live, ...input.newlyOn])
  const liveTotal = totalOf(liveDistinct)
  const baseline =
    input.averageDailySpendMinor !== null &&
    input.averageDailySpendMinor > liveTotal
      ? input.averageDailySpendMinor
      : liveTotal
  const windowTotal = totalOf(windowDistinct)
  const committedAfter = totalOf(afterDistinct)
  const ratio =
    parseRatio(input.settings.warningRatio) ??
    (parseRatio(DEFAULT_SPEND_WARNING_RATIO) as bigint)
  const verdict = (
    refused: ExposureVerdict["refused"],
    warning: boolean,
  ): ExposureVerdict => ({
    refused,
    warning,
    windowTotalMinor: windowTotal,
    committedAfterMinor: committedAfter,
    baselineMinor: baseline,
  })
  const maximum = maximumOf(input.settings, input.currency, input.decimals)
  if (
    maximum === "unreadable" ||
    (maximum !== "none" && input.hasUnverifiable)
  ) {
    return verdict("maximumUnverifiable", false)
  }
  if (maximum !== "none") {
    const single = [...newlyDistinct.values()].some(
      (amount) => amount > maximum,
    )
    if (single || windowTotal > maximum) {
      return verdict("aboveMaximum", false)
    }
  }
  // Nothing newly switched on (every resource was already live): nothing to warn about.
  const warning =
    newlyDistinct.size > 0 && exceedsRatio(committedAfter, baseline, ratio)
  return verdict(null, warning)
}
