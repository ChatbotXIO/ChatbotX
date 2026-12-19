import {
  AI_CREDIT_MARKUP_BPS_MAX,
  type PlatformAiPricing,
} from "@chatbotx.io/database/partials"

/**
 * AI Platform pricing. Pure: no I/O, no logging, `bigint` throughout, and the
 * charge is rounded exactly once (up, to the milli-credit).
 *
 * Units:
 * - a cost price is in micro-USD (per 1M tokens, per minute or per call);
 * - tokens × micro-USD-per-1M = pico-USD (1 USD = 10^12 pico-USD);
 * - 1 credit = $0.001 for every tenant, so 1 milli-credit = 10^6 pico-USD.
 */

/** 1 credit = $0.001 = 10^6 nano-USD (also: 1 milli-credit = 10^6 pico-USD). */
export const AI_CREDIT_USD_NANO = 1_000_000n
const BPS_DENOMINATOR = 10_000n
const PICO_PER_MICRO = 1_000_000n
const MICRO_USD_PER_CREDIT = 1000n

/** Token counts the provider reported; either may be missing. */
export type PlatformAiTokenUsage = {
  inputTokens?: number | undefined
  outputTokens?: number | undefined
  audioDurationMs?: number
  cacheRead?: number
  cacheWrite?: number
  cacheWrite5m?: number
  cacheWrite1h?: number
  responseModel?: string
}

export type PlatformAiCost = {
  /** Numerator of provider cost in pico-USD before markup. */
  costPico: bigint
  /** Exact cost is costPico / divisor for duration pricing. */
  divisor?: bigint
  /**
   * A token count the pricing needs was missing (or not a non-negative
   * number) and was counted as 0. The caller logs it with provider and model.
   */
  usageMissing: boolean
}

const ceilDiv = (numerator: bigint, denominator: bigint): bigint =>
  numerator <= 0n ? 0n : (numerator + denominator - 1n) / denominator

const assertMarkupBps = (markupBps: number): void => {
  if (
    !Number.isInteger(markupBps) ||
    markupBps < 0 ||
    markupBps > AI_CREDIT_MARKUP_BPS_MAX
  ) {
    throw new RangeError(`Invalid AI markup: ${markupBps} bps`)
  }
}

/** A usable token count, or `undefined` when missing or invalid. */
const tokenCount = (value: number | undefined): bigint | undefined =>
  value !== undefined && Number.isFinite(value) && value >= 0
    ? BigInt(Math.trunc(value))
    : undefined

/**
 * The provider cost of one call, in pico-USD (no rounding). `token`: input
 * and output tokens at their prices; `embedding`: input tokens; `perCall`:
 * the fixed price (usage is ignored).
 */
export const costPicoUsd = (
  pricing: PlatformAiPricing,
  usage: PlatformAiTokenUsage | undefined,
): PlatformAiCost => {
  if (pricing.type === "perMinute") {
    const ms = usage?.audioDurationMs
    const measured = ms !== undefined && Number.isSafeInteger(ms) && ms >= 0
    return {
      costPico:
        BigInt(measured ? ms : 0) *
        BigInt(pricing.microUsdPerMinute) *
        PICO_PER_MICRO,
      divisor: 60_000n,
      usageMissing: !measured,
    }
  }
  if (pricing.type === "perCall") {
    return {
      costPico: BigInt(pricing.microUsdPerCall) * PICO_PER_MICRO,
      usageMissing: false,
    }
  }

  const input = tokenCount(usage?.inputTokens)
  const inputCost = (input ?? 0n) * BigInt(pricing.inputMicroUsdPer1M)
  if (pricing.type === "embedding") {
    return { costPico: inputCost, usageMissing: input === undefined }
  }

  const output = tokenCount(usage?.outputTokens)
  return {
    costPico: inputCost + (output ?? 0n) * BigInt(pricing.outputMicroUsdPer1M),
    usageMissing: input === undefined || output === undefined,
  }
}

/**
 * Credits to charge for a cost, with the tenant's markup, in milli-credits,
 * rounded UP once: a tiny but non-zero cost never becomes free.
 * `ceil(costPico × (10000 + bps) / (10^6 × 10000))`.
 */
export const toMilliCredits = (
  costPico: bigint,
  markupBps: number,
  divisor = 1n,
): bigint => {
  assertMarkupBps(markupBps)
  return ceilDiv(
    costPico * (BPS_DENOMINATOR + BigInt(markupBps)),
    AI_CREDIT_USD_NANO * BPS_DENOMINATOR * divisor,
  )
}

/**
 * Milli-credits as the exact `numeric(20,3)` string written to
 * `UserQuota.aiCreditUsed` / `PlatformAiUsageDaily.creditsCharged`:
 * `7800n` → `"7.800"`.
 */
export const milliCreditsToString = (milliCredits: bigint): string => {
  const sign = milliCredits < 0n ? "-" : ""
  const abs = milliCredits < 0n ? -milliCredits : milliCredits
  const whole = abs / 1000n
  const fraction = (abs % 1000n).toString().padStart(3, "0")
  return `${sign}${whole}.${fraction}`
}

/** Cost in whole micro-USD for `PlatformAiUsageDaily.costMicroUsd` (rounded up). */
export const costPicoToMicroUsd = (costPico: bigint, divisor = 1n): bigint =>
  ceilDiv(costPico, PICO_PER_MICRO * divisor)

/** Selling price in credits (markup included), for UI and the public API. */
export type PlatformAiCreditPrice =
  | { type: "token"; inputPer1M: number; outputPer1M: number }
  | { type: "embedding"; inputPer1M: number }
  | { type: "perMinute"; perMinute: number }
  | { type: "perCall"; perCall: number }

/**
 * Micro-USD with markup → credits, cut (not rounded up) to 3 decimals. A
 * display price: it never exposes the cost price or the markup on its own.
 */
const microUsdToCreditPrice = (microUsd: number, markupBps: number): number => {
  const milliCredits =
    (BigInt(microUsd) * (BPS_DENOMINATOR + BigInt(markupBps)) * 1000n) /
    (MICRO_USD_PER_CREDIT * BPS_DENOMINATOR)
  return Number(milliCredits) / 1000
}

/**
 * The selling price of a model in credits (per 1M tokens, or per call), cost
 * plus markup. Example: $0.15 / $0.60 per 1M at 30% → 195 / 780 credits.
 */
export const displayCreditPrice = (
  pricing: PlatformAiPricing,
  markupBps: number,
): PlatformAiCreditPrice => {
  assertMarkupBps(markupBps)
  switch (pricing.type) {
    case "token":
      return {
        type: "token",
        inputPer1M: microUsdToCreditPrice(
          pricing.inputMicroUsdPer1M,
          markupBps,
        ),
        outputPer1M: microUsdToCreditPrice(
          pricing.outputMicroUsdPer1M,
          markupBps,
        ),
      }
    case "embedding":
      return {
        type: "embedding",
        inputPer1M: microUsdToCreditPrice(
          pricing.inputMicroUsdPer1M,
          markupBps,
        ),
      }
    case "perMinute":
      return {
        type: "perMinute",
        perMinute: microUsdToCreditPrice(pricing.microUsdPerMinute, markupBps),
      }
    case "perCall":
      return {
        type: "perCall",
        perCall: microUsdToCreditPrice(pricing.microUsdPerCall, markupBps),
      }
    default: {
      const exhaustive: never = pricing
      return exhaustive
    }
  }
}
