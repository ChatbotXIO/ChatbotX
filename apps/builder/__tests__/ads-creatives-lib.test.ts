import { describe, expect, test } from "vitest"
import {
  bestFirstOf,
  buildCreativeAdsHref,
  creativeMetricOf,
  creativesOutcomeOf,
  isSmallImage,
  isTinyImage,
  revenueCurrenciesOf,
  safeThumbnailUrl,
  splitByRank,
} from "@/features/ads/lib/ads-creatives"
import { creative, creativesReport } from "./helpers/ads-creatives-fixtures"

describe("safeThumbnailUrl", () => {
  test.each([
    [
      "https://scontent.example.net/a.jpg",
      "https://scontent.example.net/a.jpg",
    ],
    ["http://scontent.example.net/a.jpg", null],
    ["data:image/png;base64,AAAA", null],
    ["javascript:alert(1)", null],
    ["//scontent.example.net/a.jpg", null],
    ["/relative.jpg", null],
    ["not a url", null],
    ["", null],
    [null, null],
  ])("%s -> %s", (url, expected) => {
    expect(safeThumbnailUrl(url)).toBe(expected)
  })
})

describe("isSmallImage", () => {
  test("a 21x21 share thumbnail is small; a 320x320 one and an unloaded one are not", () => {
    expect(isSmallImage({ naturalWidth: 21, naturalHeight: 21 })).toBe(true)
    expect(isSmallImage({ naturalWidth: 161, naturalHeight: 144 })).toBe(true)
    expect(isSmallImage({ naturalWidth: 320, naturalHeight: 320 })).toBe(false)
    expect(isSmallImage({ naturalWidth: 0, naturalHeight: 0 })).toBe(false)
  })
})

describe("isTinyImage", () => {
  test("under 64px on either side is not a picture; 64 and an unloaded image are", () => {
    expect(isTinyImage({ naturalWidth: 21, naturalHeight: 21 })).toBe(true)
    expect(isTinyImage({ naturalWidth: 320, naturalHeight: 63 })).toBe(true)
    expect(isTinyImage({ naturalWidth: 64, naturalHeight: 64 })).toBe(false)
    expect(isTinyImage({ naturalWidth: 0, naturalHeight: 0 })).toBe(false)
  })
})

describe("buildCreativeAdsHref", () => {
  const base = {
    workspaceId: "ws-1",
    adAccountId: "act_1",
    creativeId: "cr_1",
    range: { from: "2026-12-10", to: "2026-12-12" },
    channel: null,
    inboxIds: [],
  }

  test("opens the Ads tab at ad level for the account and creative over the same range", () => {
    const url = new URL(buildCreativeAdsHref(base), "https://x.test")

    expect(url.pathname).toBe("/space/ws-1/ads/ad-performance")
    expect(Object.fromEntries(url.searchParams)).toEqual({
      level: "ad",
      account: "act_1",
      creative: "cr_1",
      status: "all",
      from: "2026-12-10",
      to: "2026-12-12",
    })
  })

  test("carries the channel and inboxes, and encodes a creative id", () => {
    const url = new URL(
      buildCreativeAdsHref({
        ...base,
        creativeId: "a b&c",
        channel: "messenger",
        inboxIds: ["11", "12"],
      }),
      "https://x.test",
    )

    expect(url.searchParams.get("creative")).toBe("a b&c")
    expect(url.searchParams.get("channel")).toBe("messenger")
    expect(url.searchParams.get("inboxIds")).toBe("11,12")
  })
})

describe("splitByRank", () => {
  test("keeps the server's order inside the ranked and the not ranked group", () => {
    const list = [
      creative({ creativeId: "a" }),
      creative({ creativeId: "b", rankEligible: false }),
      creative({ creativeId: "c" }),
      creative({ creativeId: "d", rankEligible: false }),
    ]

    const { ranked, notRanked } = splitByRank(list)

    expect(ranked.map((c) => c.creativeId)).toEqual(["a", "c"])
    expect(notRanked.map((c) => c.creativeId)).toEqual(["b", "d"])
  })
})

describe("bestFirstOf", () => {
  test("cost keys ascend, the rest descend: the server's table", () => {
    expect(bestFirstOf("cpc")).toBe("asc")
    expect(bestFirstOf("costPerConversation")).toBe("asc")
    expect(bestFirstOf("spend")).toBe("desc")
    expect(bestFirstOf("ctr")).toBe("desc")
  })
})

describe("revenueCurrenciesOf", () => {
  test("lists the currencies of the totals' revenue, sorted; none when uncounted", () => {
    const totals = creativesReport().totals
    expect(revenueCurrenciesOf(totals)).toEqual(["USD", "VND"])
    expect(
      revenueCurrenciesOf({
        ...totals,
        ours: { ...totals.ours, revenueByCurrency: null },
      }),
    ).toEqual([])
  })
})

describe("creativeMetricOf", () => {
  test("money, count and percent keep their value and no reason", () => {
    const card = creative()

    expect(creativeMetricOf(card, "spend", "USD", null)).toEqual({
      format: "money",
      value: 120.5,
      currency: "USD",
      reason: null,
    })
    expect(creativeMetricOf(card, "conversations", "USD", null).value).toBe(12)
    expect(creativeMetricOf(card, "ctr", "USD", null)).toMatchObject({
      format: "percent",
      value: 2,
    })
  })

  test("cost per conversation gives the server's reason when it has no value", () => {
    const card = creative({
      ours: {
        ...creative().ours,
        costPerConversation: { value: null, reason: "partlyCounted" },
      },
    })

    expect(
      creativeMetricOf(card, "costPerConversation", "USD", null),
    ).toMatchObject({ value: null, reason: "partlyCounted" })
  })

  test("a missing ratio takes the reason the server gave the creative: noValue, or notEnoughData", () => {
    const card = creative({
      rankEligible: false,
      rankReason: "notEnoughData",
      metrics: { ...creative().metrics, ctr: null },
    })

    expect(creativeMetricOf(card, "ctr", "USD", null).reason).toBe(
      "notEnoughData",
    )
    expect(
      creativeMetricOf({ ...card, rankReason: "noValue" }, "ctr", "USD", null)
        .reason,
    ).toBe("noValue")
  })

  test("a count that is not counted says so, apart from a genuine zero", () => {
    const uncounted = creative({
      ours: { ...creative().ours, conversations: null, closedOrders: null },
    })
    const zero = creative({ ours: { ...creative().ours, conversations: 0 } })

    expect(
      creativeMetricOf(uncounted, "conversations", "USD", null).reason,
    ).toBe("notCounted")
    expect(
      creativeMetricOf(uncounted, "closedOrders", "USD", null).reason,
    ).toBe("notCounted")
    expect(creativeMetricOf(zero, "conversations", "USD", null)).toMatchObject({
      value: 0,
      reason: null,
    })
  })

  test("revenue is the amount in the chosen currency; another currency has no value", () => {
    const card = creative()

    expect(creativeMetricOf(card, "revenue", "USD", "USD")).toMatchObject({
      value: 250,
      currency: "USD",
    })
    expect(creativeMetricOf(card, "revenue", "USD", "VND")).toMatchObject({
      value: null,
      reason: "noValue",
    })
    expect(
      creativeMetricOf(
        creative({ ours: { ...card.ours, revenueByCurrency: null } }),
        "revenue",
        "USD",
        "USD",
      ).reason,
    ).toBe("notCounted")
  })
})

describe("creativesOutcomeOf", () => {
  const retry = { isFetching: false, refetch: () => undefined }

  test("a size limit a narrower range cures carries no reason; too many ads does", () => {
    const narrower = creativesOutcomeOf(
      { state: "tooLarge", reason: "tooManyRows" },
      retry,
    )
    expect(narrower.block).toBe("tooLarge")
    expect(narrower.reason).toBeUndefined()
    expect(
      creativesOutcomeOf({ state: "tooLarge", reason: "tooManyAds" }, retry),
    ).toMatchObject({ block: "tooLarge", reason: "tooManyAds" })
  })

  test("unavailable keeps its reason and wait; the other states carry the state only", () => {
    expect(
      creativesOutcomeOf(
        {
          state: "unavailable",
          reason: "accountThrottled",
          retryAfterSeconds: 90,
        },
        retry,
      ),
    ).toMatchObject({
      block: "unavailable",
      reason: "accountThrottled",
      retryAfterSeconds: 90,
    })
    expect(creativesOutcomeOf({ state: "notConnected" }, retry)).toMatchObject({
      block: "notConnected",
    })
    expect(
      creativesOutcomeOf({ state: "reconnectRequired" }, retry).block,
    ).toBe("reconnectRequired")
    expect(
      creativesOutcomeOf({ state: "adAccountNotFound" }, retry).block,
    ).toBe("adAccountNotFound")
  })
})
