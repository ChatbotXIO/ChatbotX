import { describe, expect, test } from "vitest"
import {
  CREATIVE_RANK_MIN_IMPRESSIONS,
  CREATIVE_RANKING_RULES,
  CREATIVE_SORT_KEYS,
  rankCreatives,
} from "../src/ads-creatives/ranking"
import type { AdsCreative } from "../src/ads-creatives/schema"

type Input = {
  creativeId: string
  impressions?: number
  ctr?: number | null
  spend?: number
  conversations?: number | null
  cost?: number | null
  revenue?: { currency: string; amount: string }[] | null
}

const creativeOf = (input: Input) => ({
  creativeId: input.creativeId,
  metrics: {
    spend: input.spend ?? 10,
    impressions: input.impressions ?? 5000,
    clicks: 0,
    ctr: input.ctr === undefined ? 1 : input.ctr,
    cpc: null,
    cpm: null,
    linkClicks: null,
    linkCtr: null,
    linkCpc: null,
    messagingConversationsStarted: null,
    purchases: null,
    purchaseValue: null,
  } satisfies AdsCreative["metrics"],
  ours: {
    conversations: input.conversations === undefined ? 1 : input.conversations,
    phones: null,
    newOrders: null,
    closedOrders: null,
    unknownOrders: null,
    closeRate: null,
    revenueByCurrency: input.revenue === undefined ? null : input.revenue,
    costPerConversation: {
      value: input.cost === undefined ? null : input.cost,
      reason: null,
    },
  } satisfies AdsCreative["ours"],
})

const ids = (ranked: { creativeId: string }[]) =>
  ranked.map((entry) => entry.creativeId)

describe("rankCreatives", () => {
  test("every sort key has a rule, and cost keys rank ascending", () => {
    expect(Object.keys(CREATIVE_RANKING_RULES).sort()).toEqual(
      [...CREATIVE_SORT_KEYS].sort(),
    )
    expect(
      CREATIVE_SORT_KEYS.filter(
        (key) => CREATIVE_RANKING_RULES[key].bestFirst === "asc",
      ).sort(),
    ).toEqual(["costPerConversation", "cpc", "cpm"])
  })

  test("an additive key has no eligibility rule: a creative with no impressions is ranked by it", () => {
    const ranked = rankCreatives(
      [
        creativeOf({ creativeId: "1", spend: 5, impressions: 0 }),
        creativeOf({ creativeId: "2", spend: 9, impressions: 0 }),
      ],
      { sortBy: "spend", sortDirection: "desc", sortCurrency: undefined },
    )

    expect(ids(ranked)).toEqual(["2", "1"])
    expect(ranked.every((entry) => entry.rankEligible)).toBe(true)
    expect(ranked.every((entry) => entry.rankReason === null)).toBe(true)
  })

  test("a ratio key ranks only creatives with enough impressions: the others follow with notEnoughData, even with a better ratio", () => {
    const ranked = rankCreatives(
      [
        creativeOf({
          creativeId: "few",
          ctr: 50,
          impressions: CREATIVE_RANK_MIN_IMPRESSIONS - 1,
        }),
        creativeOf({
          creativeId: "enough",
          ctr: 2,
          impressions: CREATIVE_RANK_MIN_IMPRESSIONS,
        }),
      ],
      { sortBy: "ctr", sortDirection: "desc", sortCurrency: undefined },
    )

    expect(ids(ranked)).toEqual(["enough", "few"])
    expect(ranked.map((entry) => entry.rankEligible)).toEqual([true, false])
    expect(ranked[1]?.rankReason).toBe("notEnoughData")
  })

  test("nulls come last in both directions, after the under-threshold creatives, and ties are broken by creative id", () => {
    const creatives = [
      creativeOf({ creativeId: "9", ctr: null }),
      creativeOf({ creativeId: "3", ctr: 1 }),
      creativeOf({ creativeId: "1", ctr: 1 }),
      creativeOf({ creativeId: "2", ctr: 4 }),
      creativeOf({ creativeId: "5", ctr: 9, impressions: 10 }),
    ]

    const desc = rankCreatives(creatives, {
      sortBy: "ctr",
      sortDirection: "desc",
      sortCurrency: undefined,
    })
    const asc = rankCreatives(creatives, {
      sortBy: "ctr",
      sortDirection: "asc",
      sortCurrency: undefined,
    })

    expect(ids(desc)).toEqual(["2", "1", "3", "5", "9"])
    expect(ids(asc)).toEqual(["1", "3", "2", "5", "9"])
  })

  test("a creative with no value is never ranked, whatever its impressions: noValue, after the too-few-impressions ones, in both directions", () => {
    const creatives = [
      creativeOf({ creativeId: "a-null-enough", ctr: null }),
      creativeOf({ creativeId: "b-few", ctr: 9, impressions: 10 }),
      creativeOf({ creativeId: "c-ok", ctr: 3 }),
      creativeOf({ creativeId: "d-null-few", ctr: null, impressions: 10 }),
    ]
    const rank = (sortDirection: "asc" | "desc") =>
      rankCreatives(creatives, {
        sortBy: "ctr",
        sortDirection,
        sortCurrency: undefined,
      })

    for (const ranked of [rank("desc"), rank("asc")]) {
      expect(ids(ranked)).toEqual([
        "c-ok",
        "b-few",
        "a-null-enough",
        "d-null-few",
      ])
      expect(
        ranked.map((entry) => [entry.rankEligible, entry.rankReason]),
      ).toEqual([
        [true, null],
        [false, "notEnoughData"],
        [false, "noValue"],
        [false, "noValue"],
      ])
    }
  })

  test("an additive key has the same rule: no value is noValue (not counted, or no revenue in the currency)", () => {
    const ranked = rankCreatives(
      [
        creativeOf({ creativeId: "1", conversations: null }),
        creativeOf({ creativeId: "2", conversations: 3 }),
        creativeOf({ creativeId: "3", conversations: 0 }),
      ],
      {
        sortBy: "conversations",
        sortDirection: "desc",
        sortCurrency: undefined,
      },
    )
    expect(ids(ranked)).toEqual(["2", "3", "1"])
    expect(ranked.map((entry) => entry.rankReason)).toEqual([
      null,
      null,
      "noValue",
    ])

    const byRevenue = rankCreatives(
      [
        creativeOf({
          creativeId: "vnd",
          revenue: [{ currency: "VND", amount: "5" }],
        }),
        creativeOf({
          creativeId: "usd",
          revenue: [{ currency: "USD", amount: "1" }],
        }),
      ],
      { sortBy: "revenue", sortDirection: "desc", sortCurrency: "USD" },
    )
    expect(ids(byRevenue)).toEqual(["usd", "vnd"])
    expect(byRevenue[1]).toMatchObject({
      rankEligible: false,
      rankReason: "noValue",
    })
  })

  test("cost per conversation ranks the cheapest first and leaves out the ones without a value", () => {
    const ranked = rankCreatives(
      [
        creativeOf({ creativeId: "a", cost: 5 }),
        creativeOf({ creativeId: "b", cost: null }),
        creativeOf({ creativeId: "c", cost: 2 }),
      ],
      {
        sortBy: "costPerConversation",
        sortDirection: CREATIVE_RANKING_RULES.costPerConversation.bestFirst,
        sortCurrency: undefined,
      },
    )

    expect(ids(ranked)).toEqual(["c", "a", "b"])
  })

  test("revenue compares in the chosen currency only; a creative with none in it comes last", () => {
    const ranked = rankCreatives(
      [
        creativeOf({
          creativeId: "usd",
          revenue: [{ currency: "USD", amount: "5" }],
        }),
        creativeOf({
          creativeId: "vnd",
          revenue: [{ currency: "VND", amount: "900000" }],
        }),
        creativeOf({
          creativeId: "both",
          revenue: [
            { currency: "USD", amount: "7.5" },
            { currency: "VND", amount: "1" },
          ],
        }),
      ],
      { sortBy: "revenue", sortDirection: "desc", sortCurrency: "USD" },
    )

    expect(ids(ranked)).toEqual(["both", "usd", "vnd"])
  })

  test("conversations not counted (null) rank last", () => {
    const ranked = rankCreatives(
      [
        creativeOf({ creativeId: "1", conversations: null }),
        creativeOf({ creativeId: "2", conversations: 0 }),
      ],
      {
        sortBy: "conversations",
        sortDirection: "desc",
        sortCurrency: undefined,
      },
    )

    expect(ids(ranked)).toEqual(["2", "1"])
  })
})
