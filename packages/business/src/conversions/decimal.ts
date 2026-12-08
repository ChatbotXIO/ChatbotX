/**
 * Exact arithmetic on non-negative decimal strings (`numeric` sums from
 * PostgreSQL, order line totals), so amounts never go through a float.
 */
const TRAILING_ZEROS = /0+$/
const LEADING_ZEROS = /^0+(?=\d)/

/** `19.90` and `19.9` are one amount; no float, so long decimals stay distinct. */
export const canonicalDecimal = (value: string): string => {
  const [integer = "", fraction = ""] = value.trim().split(".")
  const whole = integer.replace(LEADING_ZEROS, "")
  const decimals = fraction.replace(TRAILING_ZEROS, "")
  return decimals ? `${whole}.${decimals}` : whole
}

const parse = (value: string): { digits: bigint; scale: number } => {
  const [whole = "0", fraction = ""] = value.split(".")
  return { digits: BigInt(`${whole}${fraction}`), scale: fraction.length }
}

export function addDecimal(a: string, b: string): string {
  const left = parse(a)
  const right = parse(b)
  const scale = Math.max(left.scale, right.scale)
  const sum =
    left.digits * 10n ** BigInt(scale - left.scale) +
    right.digits * 10n ** BigInt(scale - right.scale)
  if (scale === 0) {
    return sum.toString()
  }
  const padded = sum.toString().padStart(scale + 1, "0")
  const whole = padded.slice(0, -scale)
  const fraction = padded.slice(-scale).replace(TRAILING_ZEROS, "")
  return fraction ? `${whole}.${fraction}` : whole
}

const LINE_AMOUNT_SCALE = 4

/**
 * The total of order lines (`price * quantity` each) as a canonical decimal
 * string, computed on integers scaled to four decimals: no float arithmetic, so
 * `0.1 + 0.2` is `0.3`.
 */
export function sumLineAmounts(
  lines: readonly { price: number; quantity: number }[],
): string {
  const scaled = lines.reduce(
    (sum, line) =>
      sum +
      BigInt(line.price.toFixed(LINE_AMOUNT_SCALE).replace(".", "")) *
        BigInt(line.quantity),
    0n,
  )
  const digits = scaled.toString().padStart(LINE_AMOUNT_SCALE + 1, "0")
  return canonicalDecimal(
    `${digits.slice(0, -LINE_AMOUNT_SCALE)}.${digits.slice(-LINE_AMOUNT_SCALE)}`,
  )
}
