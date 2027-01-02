// @vitest-environment node

import { describe, expect, test } from "vitest"
import {
  formatAdMetric,
  formatMetaPercent,
} from "@/features/ads/lib/format-ads-metric"
import {
  adsPageParsers,
  resolveAdsRange,
} from "@/features/ads/schema/ads-overview-search-params"

const context = { locale: "en", currency: "USD" }

describe("formatAdMetric", () => {
  test("writes Meta's CTR, already a percentage, once", () => {
    expect(formatAdMetric("linkCtr", 2.5, context)).toBe("2.50%")
  })

  test("writes a missing value as a dash, never as zero", () => {
    expect(formatAdMetric("reach", null, context)).toBe("-")
    expect(formatAdMetric("costPerConversation", null, context)).toBe("-")
  })

  test("writes money in the ad account's currency", () => {
    expect(formatAdMetric("spend", 1234.5, context)).toBe("$1,234.50")
  })

  test("writes money with no currency symbol when the currency is unknown", () => {
    expect(
      formatAdMetric("spend", 1234.5, { locale: "en", currency: null }),
    ).toBe("1,234.5")
  })
})

describe("resolveAdsRange", () => {
  const now = new Date(2026, 11, 14)

  test("defaults to the last 30 days", () => {
    expect(resolveAdsRange({ from: null, to: null }, now)).toEqual({
      from: "2026-11-15",
      to: "2026-12-14",
      clamped: false,
    })
  })

  test.each([
    ["reversed", { from: "2026-12-10", to: "2026-12-01" }],
    ["not a date", { from: "yesterday", to: "2026-12-01" }],
    ["not a calendar day", { from: "2026-02-30", to: "2026-12-01" }],
  ])("falls back to the default when the range is %s", (_name, params) => {
    expect(resolveAdsRange(params, now).to).toBe("2026-12-14")
  })

  test("clamps a future end to today", () => {
    expect(
      resolveAdsRange({ from: "2026-12-01", to: "2026-12-31" }, now),
    ).toEqual({ from: "2026-12-01", to: "2026-12-14", clamped: false })
  })

  test("keeps a range longer than 90 days up to 366 days", () => {
    expect(
      resolveAdsRange({ from: "2025-12-14", to: "2026-12-14" }, now),
    ).toEqual({ from: "2025-12-14", to: "2026-12-14", clamped: false })
  })

  test.each([
    ["a 367-day range", { from: "2025-12-13", to: "2026-12-14" }],
    ["Lifetime", { from: "2019-03-02", to: "2026-12-14" }],
  ])("clamps %s to the latest 366 days and flags it", (_name, params) => {
    expect(resolveAdsRange(params, now)).toEqual({
      from: "2025-12-14",
      to: "2026-12-14",
      clamped: true,
    })
  })

  test("clamps by calendar days across a DST change", () => {
    const march = new Date(2026, 2, 29)
    expect(
      resolveAdsRange({ from: "2020-01-01", to: "2026-03-29" }, march),
    ).toEqual({ from: "2025-03-29", to: "2026-03-29", clamped: true })
  })
})

describe("adsPageParsers from/to", () => {
  test("accept only a real YYYY-MM-DD day", () => {
    expect(adsPageParsers.from.parse("2026-12-10")).toBe("2026-12-10")
    for (const value of ["2026-11-27T09:00", "2026-02-30", "2026-13-01", "x"]) {
      expect(adsPageParsers.from.parse(value)).toBeNull()
      expect(adsPageParsers.to.parse(value)).toBeNull()
    }
  })
})

describe("formatMetaPercent", () => {
  test("writes Meta's percentage with two decimals, and a dash when there is none", () => {
    expect(formatMetaPercent(2.5)).toBe("2.50%")
    expect(formatMetaPercent(0)).toBe("0.00%")
    expect(formatMetaPercent(null)).toBe("-")
  })
})
