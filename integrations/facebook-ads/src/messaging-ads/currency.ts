// Pure module (no HTTP client): the builder's client code imports it.
/**
 * Meta's ad-account currency offsets
 * (developers.facebook.com/documentation/ads-commerce/marketing-api/currencies):
 * 100 by default, 1 for these. Meta's list, not ISO 4217 (`TWD` has two ISO
 * decimals but offset 1).
 */
const OFFSET_ONE_CURRENCIES: ReadonlySet<string> = new Set([
  "CLP",
  "COP",
  "CRC",
  "HUF",
  "IDR",
  "ISK",
  "JPY",
  "KRW",
  "PYG",
  "TWD",
  "VND",
])

/** The decimals a typed amount may have in this currency: Meta's offset 1 is whole units, offset 100 is two decimals. */
export const metaCurrencyDecimals = (currency: string): 0 | 2 =>
  OFFSET_ONE_CURRENCIES.has(currency.toUpperCase()) ? 0 : 2

/** A Meta budget amount (minor units of the account currency) in major units. */
export const metaMinorToMajor = (minor: number, currency: string): number =>
  OFFSET_ONE_CURRENCIES.has(currency.toUpperCase()) ? minor : minor / 100

const DECIMAL_AMOUNT_PATTERN = /^(\d+)(?:\.(\d+))?$/
const NON_ZERO_DIGIT_PATTERN = /[1-9]/

/**
 * A decimal amount typed in the account currency (`"50000"`, `"10.5"`) as Meta
 * minor units, computed on the digits so no float is involved. Null when the
 * text is not a plain decimal, has more decimals than the currency's offset
 * carries (never rounded: the seller would pay a different budget), or is too
 * large to be a safe integer.
 */
export function metaMajorToMinor(
  amount: string,
  currency: string,
): number | null {
  const match = DECIMAL_AMOUNT_PATTERN.exec(amount.trim())
  if (!match) {
    return null
  }
  const digits = metaCurrencyDecimals(currency)
  const fraction = match[2] ?? ""
  if (NON_ZERO_DIGIT_PATTERN.test(fraction.slice(digits))) {
    return null
  }
  const minor = Number(
    `${match[1]}${fraction.slice(0, digits).padEnd(digits, "0")}`,
  )
  return Number.isSafeInteger(minor) ? minor : null
}
