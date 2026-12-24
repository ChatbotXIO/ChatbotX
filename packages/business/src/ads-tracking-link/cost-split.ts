import { getCurrencyFractionDigits } from "@chatbotx.io/utils/money"

const MS_PER_DAY = 86_400_000
const TRAILING_ZEROS = /0+$/

const dayNumber = (day: string): number =>
  Date.parse(`${day}T00:00:00.000Z`) / MS_PER_DAY

/** Days from `from` to `to`, both included. */
export const daysInclusive = (from: string, to: string): number =>
  dayNumber(to) - dayNumber(from) + 1

/** Whether `[aFrom, aTo]` and `[bFrom, bTo]` (YYYY-MM-DD, inclusive) share a day. */
export const daysOverlap = (
  a: { fromDate: string; toDate: string },
  b: { fromDate: string; toDate: string },
): boolean => a.fromDate <= b.toDate && b.fromDate <= a.toDate

/**
 * The part of an entry's amount that falls on the days of `[firstDay,
 * lastDay]`: the amount split evenly over the entry's days in minor units,
 * the remainder (`amount % days`) on its last day. 700.000 đ over 7 days is
 * 100.000 đ a day; 1.000.000 đ over 3 days is 333.333, 333.333 and 333.334.
 */
export function costInRange(
  entry: { fromDate: string; toDate: string; amountMinor: bigint },
  range: { firstDay: string; lastDay: string },
): bigint {
  const from = entry.fromDate > range.firstDay ? entry.fromDate : range.firstDay
  const to = entry.toDate < range.lastDay ? entry.toDate : range.lastDay
  if (from > to) {
    return 0n
  }
  const days = BigInt(daysInclusive(entry.fromDate, entry.toDate))
  const perDay = entry.amountMinor / days
  const covered = BigInt(daysInclusive(from, to))
  const remainder = to === entry.toDate ? entry.amountMinor % days : 0n
  return perDay * covered + remainder
}

/** `12.50` USD → 1250n; null when it has more decimals than the currency has. */
export function toMinorUnits(amount: string, currency: string): bigint | null {
  const digits = getCurrencyFractionDigits(currency)
  const [whole = "0", fraction = ""] = amount.split(".")
  if (fraction.length > digits) {
    return null
  }
  return BigInt(`${whole}${fraction.padEnd(digits, "0")}`)
}

/** 1250n USD → `12.5`; 700000n VND → `700000`. */
export function fromMinorUnits(amountMinor: bigint, currency: string): string {
  const digits = getCurrencyFractionDigits(currency)
  if (digits === 0) {
    return amountMinor.toString()
  }
  const text = amountMinor.toString().padStart(digits + 1, "0")
  const whole = text.slice(0, -digits)
  const fraction = text.slice(-digits).replace(TRAILING_ZEROS, "")
  return fraction ? `${whole}.${fraction}` : whole
}

/** A minor-unit amount as the reports' major-unit number. */
export const minorToMajorNumber = (
  amountMinor: bigint,
  currency: string,
): number => Number(fromMinorUnits(amountMinor, currency))
