import { describe, expect, test } from "vitest"
import {
  costPicoToMicroUsd,
  costPicoUsd,
  displayCreditPrice,
  milliCreditsToString,
  toMilliCredits,
} from "../src/ai-platform/pricing"

const usd = (amount: number) => Math.round(amount * 1_000_000)

const credits = (
  pricing: Parameters<typeof costPicoUsd>[0],
  usage: Parameters<typeof costPicoUsd>[1],
  markupBps: number,
) => {
  const { costPico, usageMissing, divisor } = costPicoUsd(pricing, usage)
  return {
    credits: milliCreditsToString(toMilliCredits(costPico, markupBps, divisor)),
    costMicroUsd: costPicoToMicroUsd(costPico, divisor),
    usageMissing,
  }
}

const gpt = {
  type: "token" as const,
  inputMicroUsdPer1M: usd(2),
  outputMicroUsdPer1M: usd(8),
}

describe("AI Platform pricing", () => {
  test("1,000 in + 500 out at $2/$8 per 1M, no markup → 6 credits", () => {
    expect(credits(gpt, { inputTokens: 1000, outputTokens: 500 }, 0)).toEqual({
      credits: "6.000",
      costMicroUsd: 6000n,
      usageMissing: false,
    })
  })

  test("the same call with 30% markup → 7.8 credits, cost unchanged", () => {
    expect(
      credits(gpt, { inputTokens: 1000, outputTokens: 500 }, 3000),
    ).toEqual({ credits: "7.800", costMicroUsd: 6000n, usageMissing: false })
  })

  test("an image at $0.05 per call, no markup → 50 credits", () => {
    expect(
      credits({ type: "perCall", microUsdPerCall: usd(0.05) }, undefined, 0),
    ).toEqual({ credits: "50.000", costMicroUsd: 50_000n, usageMissing: false })
  })

  test("10 tokens at $0.15 per 1M → 0.002 credit, never rounded to free", () => {
    const result = credits(
      { type: "embedding", inputMicroUsdPer1M: usd(0.15) },
      { inputTokens: 10 },
      0,
    )
    expect(result.credits).toBe("0.002")
    expect(result.costMicroUsd).toBe(2n)
  })

  test("missing usage → 0 credits and usageMissing for the caller to log", () => {
    expect(credits(gpt, undefined, 3000)).toEqual({
      credits: "0.000",
      costMicroUsd: 0n,
      usageMissing: true,
    })
    expect(credits(gpt, { inputTokens: 1_000_000 }, 0)).toEqual({
      credits: "2000.000",
      costMicroUsd: 2_000_000n,
      usageMissing: true,
    })
    expect(
      costPicoUsd(gpt, { inputTokens: Number.NaN, outputTokens: 1 })
        .usageMissing,
    ).toBe(true)
  })

  test("rejects an out-of-range markup", () => {
    expect(() => toMilliCredits(1n, -1)).toThrow(RangeError)
    expect(() => toMilliCredits(1n, 100_001)).toThrow(RangeError)
    expect(() => toMilliCredits(1n, 1.5)).toThrow(RangeError)
  })

  test("formats milli-credits exactly", () => {
    expect(milliCreditsToString(0n)).toBe("0.000")
    expect(milliCreditsToString(7654322n)).toBe("7654.322")
    expect(milliCreditsToString(-5n)).toBe("-0.005")
  })

  test("display price includes the markup in credits, without the cost", () => {
    expect(
      displayCreditPrice(
        {
          type: "token",
          inputMicroUsdPer1M: usd(0.15),
          outputMicroUsdPer1M: usd(0.6),
        },
        3000,
      ),
    ).toEqual({ type: "token", inputPer1M: 195, outputPer1M: 780 })
    expect(
      displayCreditPrice({ type: "perCall", microUsdPerCall: usd(0.05) }, 0),
    ).toEqual({ type: "perCall", perCall: 50 })
    // 1 micro-USD at 30% = 1.3 milli-credits per unit, 2 for a fixed call.
    expect(
      displayCreditPrice({ type: "perCall", microUsdPerCall: 1 }, 3000),
    ).toEqual({ type: "perCall", perCall: 0.002 })
    expect(
      displayCreditPrice({ type: "embedding", inputMicroUsdPer1M: 1 }, 3000),
    ).toEqual({ type: "embedding", inputPer1M: 0.0013 })
  })
})

const minute = { type: "perMinute" as const, microUsdPerMinute: 4500 }
test.each([
  [0, "0.000"],
  [1000, "0.098"],
  [30_000, "2.925"],
  [59_900, "5.841"],
  [60_000, "5.850"],
  [61_000, "5.948"],
  [300_000, "29.250"],
] as const)("bills %i ms once", (audioDurationMs, expected) => {
  expect(credits(minute, { audioDurationMs }, 3000)).toMatchObject({
    credits: expected,
    usageMissing: false,
  })
})
test("rounds reporting and credit separately", () => {
  expect(credits(minute, { audioDurationMs: 1 }, 3000)).toEqual({
    costMicroUsd: 1n,
    credits: "0.001",
    usageMissing: false,
  })
  expect(displayCreditPrice(minute, 3000)).toEqual({
    type: "perMinute",
    perMinute: 5.85,
  })
  expect(credits(minute, {}, 3000).usageMissing).toBe(true)
  expect(
    credits(
      {
        type: "token",
        inputMicroUsdPer1M: 500_000,
        outputMicroUsdPer1M: 60_000_000,
      },
      { inputTokens: 0, outputTokens: 747 },
      3000,
    ).credits,
  ).toBe("58.266")
  expect(
    credits(
      { type: "embedding", inputMicroUsdPer1M: 150_000 },
      { inputTokens: 10_000 },
      3000,
    ).credits,
  ).toBe("1.950")
})
