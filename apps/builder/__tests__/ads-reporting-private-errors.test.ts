// @vitest-environment node

import { describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/database/client", () => {
  const proxy: unknown = new Proxy(() => proxy, { get: () => proxy })
  return { db: proxy, sql: proxy }
})
vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import { adsReportingAuthenticatedAPI } from "@/features/ads/api/reporting"
import { possibleErrorsOnAdsReport } from "@/lib/orpc/orpc-error-helper"

type WithErrorMap = { "~orpc": { errorMap: Record<string, unknown> } }
const errorCodes = (procedure: unknown): string[] =>
  Object.keys((procedure as WithErrorMap)["~orpc"].errorMap).sort()

describe("ads report private twins", () => {
  test.each([
    "getAdPerformanceReport",
    "getDailyPerformanceReport",
  ] as const)("%s declares the errors of the public operations", (name) => {
    const codes = errorCodes(adsReportingAuthenticatedAPI[name])

    expect(codes).toEqual(
      expect.arrayContaining(Object.keys(possibleErrorsOnAdsReport)),
    )
    expect(codes).toContain("invalidInboxIds")
  })
})
