import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { resetAdsReportMocks } from "./helpers/ads-report-harness"

// The account's mutation generation (part of every Ads cache key holding its
// statuses) must never take a value it had before: an entry cached under an
// earlier generation would be served again.

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", async () => ({
  ...(await import("./helpers/ads-report-harness")).redisModule,
}))

import {
  bumpMutationGeneration,
  mutationGenerationOf,
} from "../src/ads-analytics/mutation-generation"

const HOUR_MS = 60 * 60 * 1000

beforeEach(() => {
  resetAdsReportMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("mutation generation", () => {
  test("a write long after an earlier one never brings back the earlier generation", async () => {
    await bumpMutationGeneration("meta", "act_1")
    const first = await mutationGenerationOf("meta", "act_1")

    vi.setSystemTime(Date.now() + 25 * HOUR_MS)
    await bumpMutationGeneration("meta", "act_1")

    expect(await mutationGenerationOf("meta", "act_1")).not.toBe(first)
  })

  test("a generation stays as long as writes keep coming, then each write gives a new one", async () => {
    const seen = new Set<string>()
    for (let hour = 0; hour < 30; hour += 1) {
      await bumpMutationGeneration("meta", "act_1")
      seen.add(await mutationGenerationOf("meta", "act_1"))
      vi.setSystemTime(Date.now() + HOUR_MS)
      // Never expired between writes an hour apart: still the last one.
      expect(seen.has(await mutationGenerationOf("meta", "act_1"))).toBe(true)
    }
    expect(seen.size).toBe(30)
  })
})
