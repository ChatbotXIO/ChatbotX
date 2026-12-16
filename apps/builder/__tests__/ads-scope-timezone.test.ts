// @vitest-environment node

import type { ReadyAdPerformanceReport } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { defaultCurrencyOf } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type { ReportingAdAccounts } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import { describe, expect, test } from "vitest"
import { zonedRangeInstants } from "@/features/ads/lib/ads-date-key"
import { resolveScopeTimezone } from "@/features/ads/lib/report-timezone"
import { resolveAdsRange } from "@/features/ads/schema/ads-overview-search-params"
import { getCtwaFunnelPublicRequest } from "@/features/ads/schema/public"

const account = (id: string, timezone: string, currency = "USD") =>
  ({ id, timezone, currency }) as ReportingAdAccounts["data"][number]
const accountsOf = (...data: ReportingAdAccounts["data"]) =>
  ({ data }) as ReportingAdAccounts

describe("resolveScopeTimezone", () => {
  test("a ready report's own timezone wins", () => {
    const report = { timezone: "Asia/Tokyo" } as ReadyAdPerformanceReport

    expect(
      resolveScopeTimezone(
        report,
        accountsOf(account("a", "UTC")),
        { adAccountId: "a" },
        "X/Y",
      ),
    ).toBe("Asia/Tokyo")
  })

  test("the chosen account's, or the one every account of the currency shares", () => {
    const both = accountsOf(account("a", "Asia/Tokyo"), account("b", "UTC"))

    expect(
      resolveScopeTimezone(null, both, { adAccountId: "a" }, "Europe/Paris"),
    ).toBe("Asia/Tokyo")
    expect(
      resolveScopeTimezone(
        null,
        accountsOf(account("a", "Asia/Tokyo"), account("b", "Asia/Tokyo")),
        {},
        "Europe/Paris",
      ),
    ).toBe("Asia/Tokyo")
  })

  test("only the accounts of the currency in use count: the chosen one, else the default", () => {
    const mixed = accountsOf(
      account("a", "America/New_York", "USD"),
      account("b", "Asia/Ho_Chi_Minh", "VND"),
      account("c", "Asia/Ho_Chi_Minh", "VND"),
    )

    expect(resolveScopeTimezone(null, mixed, {}, "Europe/Paris")).toBe(
      "Asia/Ho_Chi_Minh",
    )
    expect(
      resolveScopeTimezone(null, mixed, { currency: "USD" }, "Europe/Paris"),
    ).toBe("America/New_York")
  })

  test("the workspace's when there is no account or the accounts of the currency differ", () => {
    const both = accountsOf(account("a", "Asia/Tokyo"), account("b", "UTC"))

    expect(resolveScopeTimezone(null, undefined, {}, "Europe/Paris")).toBe(
      "Europe/Paris",
    )
    expect(resolveScopeTimezone(null, both, {}, "Europe/Paris")).toBe(
      "Europe/Paris",
    )
  })
})

describe("defaultCurrencyOf", () => {
  test("the currency with the most accounts, a tie going to the alphabetically first", () => {
    expect(
      defaultCurrencyOf([
        { currency: "USD" },
        { currency: "VND" },
        { currency: "VND" },
      ]),
    ).toBe("VND")
    expect(defaultCurrencyOf([{ currency: "VND" }, { currency: "EUR" }])).toBe(
      "EUR",
    )
    expect(defaultCurrencyOf([])).toBe("")
  })
})

describe("the public date range rule on a full page range", () => {
  // Today is 2026-12-16; a range over a year ago crosses both DST changes of New York.
  const now = new Date("2026-12-16T12:00:00.000Z")
  const parse = (timezone: string, from: string, to: string) => {
    const { since, until } = zonedRangeInstants({ from, to }, timezone)
    return getCtwaFunnelPublicRequest.safeParse({
      since,
      until,
      timezone,
      allChannels: true,
    })
  }

  test.each([
    "UTC",
    "Asia/Ho_Chi_Minh",
    "America/New_York",
    "Pacific/Auckland",
  ])("the clamped 366-day range is accepted in %s", (timezone) => {
    const range = resolveAdsRange({ from: "2015-01-01", to: "2026-12-16" }, now)

    expect(range.clamped).toBe(true)
    expect(parse(timezone, range.from, range.to).success).toBe(true)
  })

  test("a range of 367 days is still refused", () => {
    expect(parse("America/New_York", "2025-12-15", "2026-12-16").success).toBe(
      false,
    )
  })
})
