import { describe, expect, test } from "vitest"
import {
  createPartnershipAdRequest,
  isInstagramPostUrl,
  listPartnershipContentRequest,
} from "@/features/ads-campaign/schema/partnership"

const list = { integrationId: "7", adAccountId: "act_1" }

describe("listPartnershipContentRequest lookup", () => {
  test("accepts Instagram post and reel links, or ad codes", () => {
    expect(
      listPartnershipContentRequest.safeParse({
        ...list,
        permalinks: [
          "https://www.instagram.com/p/AbC_1-2/",
          "https://instagram.com/reel/XyZ/",
          "https://www.instagram.com/shop.name/p/AbC/",
        ],
      }).success,
    ).toBe(true)
    expect(
      listPartnershipContentRequest.safeParse({ ...list, adCodes: ["AB12"] })
        .success,
    ).toBe(true)
  })

  test.each([
    "https://example.com/p/abc/",
    "https://www.instagram.com/shop/",
    "http://www.instagram.com/p/abc/",
    "not a url",
  ])("refuses %s as a post link", (link) => {
    expect(isInstagramPostUrl(link)).toBe(false)
    expect(
      listPartnershipContentRequest.safeParse({ ...list, permalinks: [link] })
        .success,
    ).toBe(false)
  })

  test("refuses an empty code, more than 50 codes, both kinds, and a lookup with a cursor", () => {
    const post = "https://www.instagram.com/p/a/"
    const refused = [
      { adCodes: ["  "] },
      { adCodes: Array.from({ length: 51 }, (_, i) => `c${i}`) },
      { permalinks: [post], adCodes: ["a"] },
      { permalinks: [post], after: "CUR" },
    ]
    for (const lookup of refused) {
      expect(
        listPartnershipContentRequest.safeParse({ ...list, ...lookup }).success,
      ).toBe(false)
    }
  })

  test("still lists a page when no lookup is sent", () => {
    expect(
      listPartnershipContentRequest.safeParse({ ...list, after: "CUR" })
        .success,
    ).toBe(true)
  })
})

describe("createPartnershipAdRequest budget", () => {
  const base = {
    ...list,
    name: "Ad",
    contentId: "m_1",
    campaign: { specialAdCategories: ["NONE"] },
  }
  const targeting = { countries: ["US"] }
  const parse = (adSet: object) =>
    createPartnershipAdRequest.safeParse({
      ...base,
      adSet: { targeting, ...adSet },
    })

  test("takes a decimal amount or the legacy minor units", () => {
    expect(parse({ dailyBudgetAmount: "10.5" }).success).toBe(true)
    expect(parse({ dailyBudgetMinorUnits: 1000 }).success).toBe(true)
  })

  test("keeps both when both are sent, for the service to apply the precedence", () => {
    const result = parse({ dailyBudgetAmount: "5", dailyBudgetMinorUnits: 900 })
    expect(result.success && result.data.adSet).toMatchObject({
      dailyBudgetAmount: "5",
      dailyBudgetMinorUnits: 900,
    })
  })

  test.each([
    {},
    { dailyBudgetAmount: "ten" },
    { dailyBudgetAmount: "-5" },
    { dailyBudgetAmount: "1,5" },
    { dailyBudgetMinorUnits: 0 },
  ])("refuses the budget %j", (budget) => {
    expect(parse(budget).success).toBe(false)
  })

  test("still checks that the end is after the start", () => {
    expect(
      parse({
        dailyBudgetAmount: "5",
        startTime: "2026-02-01T00:00:00Z",
        endTime: "2026-01-01T00:00:00Z",
      }).success,
    ).toBe(false)
  })
})
