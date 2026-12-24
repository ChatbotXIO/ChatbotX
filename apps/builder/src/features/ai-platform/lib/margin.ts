// Client-safe: gross margin of AI Platform usage in whole micro-USD, exact
// (integer arithmetic on the credit string, no float rounding).
// 1 credit = $0.001, so 1 milli-credit = 1 micro-USD.

const CREDITS_PATTERN = /^(-?)(\d+)(?:\.(\d{1,3}))?$/
const MILLI_DIGITS = 3

/** `"1.418"` → `1418` milli-credits; `undefined` when not a numeric string. */
export const creditsToMilli = (credits: string): number | undefined => {
  const match = CREDITS_PATTERN.exec(credits.trim())
  if (!match) {
    return
  }
  const [, sign = "", whole = "0", fraction = ""] = match
  const milli =
    Number(whole) * 1000 + Number(fraction.padEnd(MILLI_DIGITS, "0"))
  return sign === "-" ? -milli : milli
}

/**
 * What the tenant earned on top of the provider: credits charged (as USD)
 * minus cost price, in micro-USD, and as a share of the credits charged
 * (`undefined` when nothing was charged, e.g. free usage).
 */
export const grossMargin = (props: {
  creditsCharged: string
  costMicroUsd: number
}): { microUsd: number; ratio: number | undefined } | undefined => {
  const revenueMicroUsd = creditsToMilli(props.creditsCharged)
  if (revenueMicroUsd === undefined) {
    return
  }
  const microUsd = revenueMicroUsd - props.costMicroUsd
  return {
    microUsd,
    ratio: revenueMicroUsd > 0 ? microUsd / revenueMicroUsd : undefined,
  }
}
