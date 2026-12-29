/**
 * The spend guard rails (Stage 3 rule 12), pure and exact: amounts are decimal
 * strings in the ad account's currency, compared as integers in that
 * currency's smallest unit (no float anywhere).
 *
 * - A WARNING (default ratio 2x) is advice that needs a typed confirmation
 *   (`confirmSpend` for an agent). It compares the target with the value now and
 *   with the value 24 hours ago, so ten small raises in a day are caught.
 * - An ENFORCED MAXIMUM (per currency, none by default) is a refusal nobody can
 *   confirm past; it is set by a superAdmin.
 */

/** The ratio of a workspace that never set one. */
export const DEFAULT_SPEND_WARNING_RATIO = "2"

/** A day, the span the repeated-raise comparison looks back over. */
export const SPEND_COMPARISON_WINDOW_MS = 24 * 60 * 60 * 1000

const AMOUNT_PATTERN = /^(\d{1,15})(?:\.(\d+))?$/
const RATIO_DECIMALS = 2
const NON_ZERO_DIGIT_PATTERN = /[1-9]/

/**
 * `"12.5"` as an integer count of the currency's smallest unit (`1250` for 2
 * decimals). Null when it is not a plain non-negative decimal, or carries more
 * decimals than the currency does (never rounded: the seller would pay another amount).
 */
export function parseAmount(text: string, decimals: number): bigint | null {
  const match = AMOUNT_PATTERN.exec(text.trim())
  if (!match) {
    return null
  }
  const fraction = match[2] ?? ""
  if (NON_ZERO_DIGIT_PATTERN.test(fraction.slice(decimals))) {
    return null
  }
  return BigInt(
    `${match[1]}${fraction.slice(0, decimals).padEnd(decimals, "0")}`,
  )
}

/** The canonical text of an amount: exactly `decimals` decimals (`"12.50"`, `"50000"`). */
export function formatAmount(units: bigint, decimals: number): string {
  if (decimals === 0) {
    return units.toString()
  }
  const digits = units.toString().padStart(decimals + 1, "0")
  return `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`
}

/** A ratio (`"2"`, `"1.5"`) in hundredths; null when it is not a decimal of at most two places or is below 1. */
export function parseRatio(text: string): bigint | null {
  const hundredths = parseAmount(text, RATIO_DECIMALS)
  return hundredths === null || hundredths < 100n ? null : hundredths
}

const RATIO_SCALE = 100n

/** True when `target` is more than `ratio` times `reference` (exact). */
export const exceedsRatio = (
  target: bigint,
  reference: bigint,
  ratio: bigint,
): boolean => reference > 0n && target * RATIO_SCALE > reference * ratio

export type SpendGuardSettings = {
  warningRatio: string
  /** Currency code (upper case) -> largest daily budget, decimal text. */
  maximums: Readonly<Record<string, string>>
}

export type BudgetGuardInput = {
  currency: string
  decimals: number
  period: "daily" | "lifetime"
  /** The budget now, decimal text. */
  current: string
  /** What it was 24 hours ago per our own history, else null. */
  dayAgo: string | null
  target: string
  /** Whole active days left of a lifetime budget (at least 1, from today or its start to its end); null when the end is unknown. */
  daysLeft: number | null
  /** What a lifetime budget already spent (budget minus remaining), decimal text; null when unknown (counted as none, the stricter reading). */
  spent: string | null
  settings: SpendGuardSettings
}

export type SpendWarning = "overRatio" | "overRatioOfDayAgo"

export type BudgetGuardVerdict = {
  warnings: SpendWarning[]
  /** The enforced maximum refuses the change; `maximumUnverifiable` when a lifetime budget has no known end to bring to daily terms. */
  refused: "aboveMaximum" | "maximumUnverifiable" | null
}

/** The enforced maximum of a currency in its smallest unit: `none` when none is set, `unreadable` when one is set that the currency cannot carry (the change is then refused, never let through). */
export function maximumOf(
  settings: SpendGuardSettings,
  currency: string,
  decimals: number,
): bigint | "none" | "unreadable" {
  const text = settings.maximums[currency.toUpperCase()]
  if (text === undefined) {
    return "none"
  }
  return parseAmount(text, decimals) ?? "unreadable"
}

/** The guard rails' verdict on one budget change; amounts that do not parse are the caller's `invalidAmount`, never judged here. */
export function judgeBudget(input: BudgetGuardInput): BudgetGuardVerdict {
  const { decimals, settings } = input
  const target = parseAmount(input.target, decimals)
  const current = parseAmount(input.current, decimals)
  const dayAgo =
    input.dayAgo === null ? null : parseAmount(input.dayAgo, decimals)
  // A ratio that does not parse never switches the maximum off: it falls back to the default.
  const ratio =
    parseRatio(settings.warningRatio) ??
    (parseRatio(DEFAULT_SPEND_WARNING_RATIO) as bigint)
  if (target === null || current === null) {
    return { warnings: [], refused: null }
  }
  const warnings: SpendWarning[] = []
  if (exceedsRatio(target, current, ratio)) {
    warnings.push("overRatio")
  }
  if (dayAgo !== null && exceedsRatio(target, dayAgo, ratio)) {
    warnings.push("overRatioOfDayAgo")
  }
  const maximum = maximumOf(settings, input.currency, decimals)
  if (maximum === "none") {
    return { warnings, refused: null }
  }
  if (maximum === "unreadable") {
    return { warnings, refused: "maximumUnverifiable" }
  }
  if (input.period === "daily") {
    return { warnings, refused: target > maximum ? "aboveMaximum" : null }
  }
  if (input.daysLeft === null) {
    return { warnings, refused: "maximumUnverifiable" }
  }
  const days = BigInt(Math.max(1, input.daysLeft))
  const spent =
    input.spent === null ? 0n : (parseAmount(input.spent, decimals) ?? 0n)
  const toSpend = target > spent ? target - spent : 0n
  // Daily terms of what is still to be spent: (target - spent) / days, compared without dividing.
  return {
    warnings,
    refused: toSpend > maximum * days ? "aboveMaximum" : null,
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/** Whole days a budget is still to run: from now (or its later start) to its end, at least 1. Times in milliseconds. */
export function activeDaysLeft(input: {
  startMs: number | null
  endMs: number
  nowMs: number
}): number {
  return Math.max(
    1,
    Math.ceil(
      (input.endMs - Math.max(input.nowMs, input.startMs ?? 0)) / DAY_MS,
    ),
  )
}

/** A bid cap or target cost moves with the ratio only (no daily maximum applies to a bid): above it now or 24 hours ago, a person must confirm. */
export function judgeBid(input: {
  decimals: number
  current: string
  dayAgo: string | null
  target: string
  settings: SpendGuardSettings
}): SpendWarning[] {
  const target = parseAmount(input.target, input.decimals)
  const current = parseAmount(input.current, input.decimals)
  const dayAgo =
    input.dayAgo === null ? null : parseAmount(input.dayAgo, input.decimals)
  const ratio =
    parseRatio(input.settings.warningRatio) ??
    (parseRatio(DEFAULT_SPEND_WARNING_RATIO) as bigint)
  if (target === null) {
    return []
  }
  const warnings: SpendWarning[] = []
  if (current !== null && exceedsRatio(target, current, ratio)) {
    warnings.push("overRatio")
  }
  if (dayAgo !== null && exceedsRatio(target, dayAgo, ratio)) {
    warnings.push("overRatioOfDayAgo")
  }
  return warnings
}

/** A spend cap is a total: only the ratio applies, to the cap now; removing it always warns. */
export function judgeSpendCap(input: {
  decimals: number
  current: string | null
  target: string | null
  settings: SpendGuardSettings
}): SpendWarning[] | "capRemoved" {
  if (input.target === null) {
    return input.current === null ? [] : "capRemoved"
  }
  const target = parseAmount(input.target, input.decimals)
  const current =
    input.current === null ? null : parseAmount(input.current, input.decimals)
  const ratio =
    parseRatio(input.settings.warningRatio) ??
    (parseRatio(DEFAULT_SPEND_WARNING_RATIO) as bigint)
  return target !== null &&
    current !== null &&
    exceedsRatio(target, current, ratio)
    ? ["overRatio"]
    : []
}

/** The lowest budget a network accepts when lowering one: `percent` above what is spent (rounded up), or null when spend is unknown. */
export function budgetFloor(input: {
  decimals: number
  budget: string
  remaining: string | null
  percentAboveSpend: number
}): string | null {
  const budget = parseAmount(input.budget, input.decimals)
  const remaining =
    input.remaining === null
      ? null
      : parseAmount(input.remaining, input.decimals)
  if (budget === null || remaining === null || remaining > budget) {
    return null
  }
  const spent = budget - remaining
  const factor = BigInt(100 + input.percentAboveSpend)
  const floor = (spent * factor + 99n) / 100n
  return formatAmount(floor, input.decimals)
}
