// Client-safe: USD amounts typed by an admin ↔ integer micro-USD stored on
// `PlatformAiModel.pricing`. Exact (string arithmetic), no float rounding.

const USD_PATTERN = /^(\d{1,7})(?:\.(\d{1,6}))?$/
const MICRO_DIGITS = 6
const TRAILING_ZEROS = /0+$/

/** `"0.15"` → `150000`; `undefined` when not a non-negative amount with ≤ 6 decimals. */
export const usdToMicro = (value: string): number | undefined => {
  const match = USD_PATTERN.exec(value.trim())
  if (!match) {
    return
  }
  const [, whole = "0", fraction = ""] = match
  return Number(whole) * 1_000_000 + Number(fraction.padEnd(MICRO_DIGITS, "0"))
}

/** `150000` → `"0.15"`. */
export const microToUsd = (micro: number): string => {
  const whole = Math.trunc(micro / 1_000_000)
  const fraction = String(micro % 1_000_000)
    .padStart(MICRO_DIGITS, "0")
    .replace(TRAILING_ZEROS, "")
  return fraction ? `${whole}.${fraction}` : String(whole)
}
