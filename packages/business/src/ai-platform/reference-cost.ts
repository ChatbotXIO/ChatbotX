import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import type { PlatformAiTokenUsage } from "./pricing"

// Standard public reference rates reviewed 2026-12-19, in micro-USD per
// million tokens. These estimates are isolated from the configured debit.
type Rates = {
  input: number
  output: number
  read: number
  write5m?: number
  write1h?: number
}
const rates: Record<string, Rates> = {
  "openai/gpt-5.4": { input: 2_500_000, output: 15_000_000, read: 250_000 },
  "openai/gpt-5.4-mini": { input: 750_000, output: 4_500_000, read: 75_000 },
  "openai/gpt-5.4-nano": { input: 200_000, output: 1_250_000, read: 20_000 },
  "gemini/gemini-3.5-flash-lite": {
    input: 300_000,
    output: 2_500_000,
    read: 30_000,
  },
  "claude/claude-sonnet-4-6": {
    input: 3_000_000,
    output: 15_000_000,
    read: 300_000,
    write5m: 3_750_000,
    write1h: 6_000_000,
  },
  "claude/claude-haiku-4-5-20251001": {
    input: 1_000_000,
    output: 5_000_000,
    read: 100_000,
    write5m: 1_250_000,
    write1h: 2_000_000,
  },
}

export function deepSeekPeak(at: Date, holiday?: boolean) {
  const hour = at.getUTCHours()
  if (
    at.getUTCDay() % 6 === 0 ||
    !((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))
  ) {
    return false
  }
  return holiday === undefined ? undefined : !holiday
}

export function referenceRates(
  provider: PlatformAiProvider,
  id: string,
  input: number,
  at: Date,
  holiday?: boolean,
): Rates | undefined {
  const key = `${provider}/${id}`
  if (key === "openai/gpt-5.4" && input > 272_000) {
    return { input: 5_000_000, output: 22_500_000, read: 500_000 }
  }
  if (key === "deepseek/deepseek-flash") {
    const peak = deepSeekPeak(at, holiday)
    if (peak === undefined) {
      return
    }
    return peak
      ? { input: 300_000, output: 1_200_000, read: 6000 }
      : { input: 150_000, output: 600_000, read: 3000 }
  }
  if (key === "gemini/gemini-3.6-flash") {
    return at.getTime() < Date.UTC(2027, 0, 1)
      ? { input: 750_000, output: 3_750_000, read: 75_000 }
      : { input: 1_500_000, output: 7_500_000, read: 150_000 }
  }
  return rates[key]
}

export function referenceCost(
  provider: PlatformAiProvider,
  id: string,
  usage: PlatformAiTokenUsage,
  at: Date,
) {
  const {
    inputTokens: input,
    outputTokens: output,
    cacheRead,
    cacheWrite = 0,
    cacheWrite5m = 0,
    cacheWrite1h = 0,
  } = usage
  if (input === undefined || output === undefined || cacheRead === undefined) {
    return
  }
  const regular = input - cacheRead - cacheWrite
  if (
    ![
      regular,
      input,
      output,
      cacheRead,
      cacheWrite,
      cacheWrite5m,
      cacheWrite1h,
    ].every((n) => Number.isSafeInteger(n) && n >= 0)
  ) {
    return
  }
  if (cacheWrite !== cacheWrite5m + cacheWrite1h) {
    return
  }
  const resolved =
    provider === "gemini" &&
    id === "gemini-3.5-flash" &&
    usage.responseModel === "gemini-3.6-flash"
      ? usage.responseModel
      : id
  const rate = referenceRates(provider, resolved, input, at)
  if (!rate || (cacheWrite && !rate.write5m)) {
    return
  }
  return (
    BigInt(regular) * BigInt(rate.input) +
    BigInt(cacheRead) * BigInt(rate.read) +
    BigInt(cacheWrite5m) * BigInt(rate.write5m ?? 0) +
    BigInt(cacheWrite1h) * BigInt(rate.write1h ?? 0) +
    BigInt(output) * BigInt(rate.output)
  )
}
