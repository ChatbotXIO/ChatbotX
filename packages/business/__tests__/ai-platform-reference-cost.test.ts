import { expect, test } from "vitest"
import { pricingBlock } from "../src/ai-platform/pricing-policy"
import {
  deepSeekPeak,
  referenceCost,
  referenceRates,
} from "../src/ai-platform/reference-cost"

const date = new Date("2026-12-21T01:00:00Z")
test.each([
  [0, false],
  [1, true],
  [4, false],
  [6, true],
  [10, false],
] as const)("peak boundary %i", (hour, expected) => {
  const at = new Date(date)
  at.setUTCHours(hour)
  expect(deepSeekPeak(at, false)).toBe(expected)
  expect(deepSeekPeak(at, true)).toBe(false)
  expect(deepSeekPeak(at)).toBe(expected ? undefined : false)
})
test("cache and context rates", () => {
  for (const n of [271_999, 272_000, 272_001]) {
    expect(referenceRates("openai", "gpt-5.4", n, date)?.input).toBe(
      n > 272_000 ? 5_000_000 : 2_500_000,
    )
  }
  const usage = { inputTokens: 100, outputTokens: 1, cacheRead: 10 }
  expect(referenceCost("openai", "gpt-5.4-mini", usage, date)).toBe(72750000n)
  expect(referenceCost("openai", "gpt-5.4-nano", usage, date)).toBe(19450000n)
  expect(
    referenceCost(
      "claude",
      "claude-sonnet-4-6",
      { ...usage, cacheWrite: 2 },
      date,
    ),
  ).toBeUndefined()
  const split = { ...usage, cacheWrite: 2, cacheWrite5m: 1, cacheWrite1h: 1 }
  expect(referenceCost("claude", "claude-sonnet-4-6", split, date)).toBe(
    291750000n,
  )
  expect(
    referenceCost("claude", "claude-haiku-4-5-20251001", split, date),
  ).toBe(97250000n)
  expect(
    referenceCost(
      "gemini",
      "gemini-3.5-flash",
      { ...usage, responseModel: "gemini-3.6-flash" },
      date,
    ),
  ).toBe(72000000n)
  expect(
    referenceRates("gemini", "gemini-3.6-flash", 100, new Date("2027-01-01"))
      ?.output,
  ).toBe(7_500_000)
  expect(
    referenceRates("deepseek", "deepseek-flash", 100, date),
  ).toBeUndefined()
  expect(
    referenceRates("deepseek", "deepseek-flash", 100, date, false)?.read,
  ).toBe(6000)
  expect(
    referenceRates(
      "deepseek",
      "deepseek-flash",
      100,
      new Date("2026-12-19T01:00:00Z"),
    )?.read,
  ).toBe(3000)
})
test("legacy combinations cannot enable an unsupported adapter", () => {
  const fixed = { type: "perCall", microUsdPerCall: 1 } as const
  for (const capability of ["imageGenerate", "textToSpeech"] as const) {
    expect(
      pricingBlock(
        {
          provider: "claude",
          providerModel: "custom",
          capabilities: [capability],
        },
        fixed,
      ),
    ).toBe("modelReview")
  }
  expect(
    pricingBlock(
      {
        provider: "openai",
        providerModel: "gpt-transcribe",
        capabilities: ["chat", "speechToText"],
      },
      { type: "perMinute", microUsdPerMinute: 500 },
    ),
  ).toBe("modelReview")
  expect(
    pricingBlock(
      {
        provider: "openai",
        providerModel: "custom",
        capabilities: ["chat", "imageInput"],
      },
      fixed,
    ),
  ).toBeUndefined()
})

test("unit policy applies to resolved provider models", () => {
  const minute = { type: "perMinute" as const, microUsdPerMinute: 4500 }
  expect(
    pricingBlock(
      {
        provider: "openai",
        providerModel: "gpt-transcribe",
        capabilities: ["speechToText"],
      },
      minute,
    ),
  ).toBeUndefined()
  expect(
    pricingBlock(
      {
        provider: "openai",
        providerModel: "custom",
        capabilities: ["speechToText"],
      },
      minute,
    ),
  ).toBe("wrongUnit")
  expect(
    pricingBlock(
      {
        provider: "gemini",
        providerModel: "gemini-embedding-001",
        capabilities: ["embedding"],
      },
      { type: "embedding", inputMicroUsdPer1M: 0 },
    ),
  ).toBeUndefined()
})
