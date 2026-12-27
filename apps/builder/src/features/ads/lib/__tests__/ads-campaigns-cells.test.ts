import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import { describe, expect, test } from "vitest"
import {
  bidStrategyKeyOf,
  budgetCellOf,
  childLevelOf,
  reviewKeyOf,
  scheduleCellOf,
  statusKeyOf,
  validTimeZone,
} from "../ads-campaigns-cells"

type Settings = NonNullable<CampaignTreeRow["settings"]>
const settings = (over: Partial<Settings> = {}): Settings => ({
  dailyBudget: null,
  lifetimeBudget: null,
  spendCap: null,
  budgetCurrency: null,
  budgetKind: "none",
  budgetKey: null,
  sharedByCount: null,
  startAt: null,
  endAt: null,
  bidStrategy: null,
  bidAmount: null,
  ...over,
})

describe("statusKeyOf", () => {
  test("an object we no longer find reads 'no longer listed', whatever its last status was", () => {
    expect(statusKeyOf({ presence: "unlisted", status: "active" })).toBe(
      "ads.campaigns.status.unlisted",
    )
    expect(statusKeyOf({ presence: "listed", status: "paused" })).toBe(
      "ads.performance.status.paused",
    )
  })

  test("deleted is the network's own word and keeps its label", () => {
    expect(statusKeyOf({ presence: "deleted", status: "deleted" })).toBe(
      "ads.performance.status.deleted",
    )
  })
})

describe("budgetCellOf", () => {
  test("daily and total budgets use the budget's currency, then the account's", () => {
    expect(
      budgetCellOf(
        settings({ budgetKind: "daily", dailyBudget: "25.000000000" }),
        "USD",
      ),
    ).toEqual({ kind: "daily", amount: 25, currency: "USD" })
    expect(
      budgetCellOf(
        settings({
          budgetKind: "lifetime",
          lifetimeBudget: "900",
          budgetCurrency: "EUR",
        }),
        "USD",
      ),
    ).toEqual({ kind: "lifetime", amount: 900, currency: "EUR" })
  })

  test("a shared budget keeps how many campaigns use it", () => {
    expect(
      budgetCellOf(
        settings({
          budgetKind: "shared",
          dailyBudget: "10",
          sharedByCount: 3,
        }),
        "USD",
      ),
    ).toEqual({ kind: "shared", amount: 10, currency: "USD", count: 3 })
  })

  test("no budget on the object is none, never a made-up zero", () => {
    expect(budgetCellOf(settings(), "USD")).toEqual({ kind: "none" })
  })
})

describe("scheduleCellOf", () => {
  test("no stored start is none (some networks never store one), never a sync problem; a start with no end is a schedule with no end date", () => {
    expect(scheduleCellOf(settings())).toEqual({ kind: "none" })
    expect(
      scheduleCellOf(settings({ startAt: "2026-12-01T00:00:00.000Z" })),
    ).toEqual({
      kind: "range",
      startAt: new Date("2026-12-01T00:00:00.000Z"),
      endAt: null,
    })
  })
})

describe("validTimeZone", () => {
  test("keeps a known zone and drops an unknown or missing one", () => {
    expect(validTimeZone("Asia/Ho_Chi_Minh")).toBe("Asia/Ho_Chi_Minh")
    expect(validTimeZone("Not/AZone")).toBeUndefined()
    expect(validTimeZone(null)).toBeUndefined()
  })
})

describe("childLevelOf", () => {
  test("a campaign opens its ad sets, an ad set its ads, an ad nothing", () => {
    expect(childLevelOf("campaign")).toBe("adSet")
    expect(childLevelOf("adSet")).toBe("ad")
    expect(childLevelOf("ad")).toBeNull()
  })
})

describe("review and bid labels", () => {
  test("known verdicts and strategies of Meta and Google have a label, an unknown value has none", () => {
    expect(reviewKeyOf("DISAPPROVED")).toBe("ads.campaigns.review.rejected")
    expect(reviewKeyOf("PENDING_REVIEW")).toBe("ads.campaigns.review.inReview")
    expect(reviewKeyOf("APPROVED_LIMITED")).toBe("ads.campaigns.review.limited")
    expect(reviewKeyOf("SOMETHING_NEW")).toBeNull()
    expect(reviewKeyOf("toString")).toBeNull()
    expect(bidStrategyKeyOf("LOWEST_COST_WITH_BID_CAP")).toBe(
      "ads.campaigns.bid.bidCap",
    )
    expect(bidStrategyKeyOf("COST_CAP")).toBe("ads.campaigns.bid.costCap")
    expect(bidStrategyKeyOf("NEW_STRATEGY")).toBeNull()
  })
})
