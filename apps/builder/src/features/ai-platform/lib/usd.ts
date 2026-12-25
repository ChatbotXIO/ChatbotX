import {
  AI_CREDIT_USD_NANO,
  costPicoUsd,
  type PlatformAiCreditPrice,
  toMilliCredits,
} from "@chatbotx.io/business/ai-platform/client"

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

export const BPS_PER_UNIT = 10_000
const CREDITS_PER_USD = 1_000_000_000 / Number(AI_CREDIT_USD_NANO)

export function sellingPriceUsd(quote: PlatformAiCreditPrice) {
  switch (quote.type) {
    case "token":
      return {
        input: quote.inputPer1M / CREDITS_PER_USD,
        output: quote.outputPer1M / CREDITS_PER_USD,
      }
    case "embedding":
      return { input: quote.inputPer1M / CREDITS_PER_USD }
    case "perMinute":
      return { input: quote.perMinute / CREDITS_PER_USD }
    case "perCall":
      return { input: quote.perCall / CREDITS_PER_USD }
    default: {
      const exhaustive: never = quote
      return exhaustive
    }
  }
}

/** Both markup previews quote the same $100 example. */
export function markupExample(markupBps: number) {
  const cost = 100
  const { costPico } = costPicoUsd(
    { type: "perCall", microUsdPerCall: cost * 1_000_000 },
    undefined,
  )
  const credits = Number(toMilliCredits(costPico, markupBps)) / 1000
  const charged = credits / CREDITS_PER_USD
  return { cost, charged, credits, margin: charged - cost }
}
