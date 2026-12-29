import { describe, expect, test } from "vitest"
import {
  dailyEquivalent,
  distinctResources,
  judgeCommittedExposure,
  wholeDaysLeft,
} from "../src/ads-entity-management/committed-exposure"

const settings = { warningRatio: "2", maximums: {} as Record<string, string> }

const resource = (identity: string, dailyMinor: bigint) => ({
  identity,
  dailyMinor,
})

const judge = (
  input: Partial<Parameters<typeof judgeCommittedExposure>[0]> = {},
) =>
  judgeCommittedExposure({
    currency: "USD",
    decimals: 2,
    settings,
    live: [],
    newlyOn: [],
    window: [],
    averageDailySpendMinor: null,
    hasUnverifiable: false,
    ...input,
  })

describe("dailyEquivalent", () => {
  test("a daily budget is itself, exact", () => {
    expect(
      dailyEquivalent({
        decimals: 2,
        period: "daily",
        amount: "12.50",
        daysLeft: null,
        spent: null,
      }),
    ).toEqual({ kind: "ok", minor: 1250n })
  })

  test("a lifetime budget is what is left over the days left, rounded UP", () => {
    // 100.00 over 3 days = 33.33.. -> 33.34 (never under-counted)
    expect(
      dailyEquivalent({
        decimals: 2,
        period: "lifetime",
        amount: "100.00",
        daysLeft: 3,
        spent: null,
      }),
    ).toEqual({ kind: "ok", minor: 3334n })
    expect(
      dailyEquivalent({
        decimals: 2,
        period: "lifetime",
        amount: "100.00",
        daysLeft: 3,
        spent: "40.00",
      }),
    ).toEqual({ kind: "ok", minor: 2000n })
  })

  test("a lifetime budget with no known end cannot be brought to daily terms", () => {
    expect(
      dailyEquivalent({
        decimals: 2,
        period: "lifetime",
        amount: "100.00",
        daysLeft: null,
        spent: null,
      }),
    ).toEqual({ kind: "unverifiable" })
  })

  test("an amount with more decimals than the currency is unverifiable, never rounded", () => {
    expect(
      dailyEquivalent({
        decimals: 0,
        period: "daily",
        amount: "10.5",
        daysLeft: null,
        spent: null,
      }),
    ).toEqual({ kind: "unverifiable" })
  })

  test("no budget is none", () => {
    expect(
      dailyEquivalent({
        decimals: 2,
        period: null,
        amount: null,
        daysLeft: null,
        spent: null,
      }),
    ).toEqual({ kind: "none" })
  })

  test("a lifetime budget that is already spent counts nothing", () => {
    expect(
      dailyEquivalent({
        decimals: 0,
        period: "lifetime",
        amount: "100",
        daysLeft: 1,
        spent: "150",
      }),
    ).toEqual({ kind: "ok", minor: 0n })
  })
})

describe("wholeDaysLeft", () => {
  const now = new Date("2026-12-27T10:00:00Z")

  test("no end is null", () => {
    expect(wholeDaysLeft(null, now)).toBeNull()
  })

  test("an end now or in the past counts as one day, never zero or negative", () => {
    expect(wholeDaysLeft(now, now)).toBe(1)
    expect(wholeDaysLeft(new Date("2026-12-20T00:00:00Z"), now)).toBe(1)
  })

  test("part of a day rounds up", () => {
    expect(wholeDaysLeft(new Date("2026-12-28T10:00:01Z"), now)).toBe(2)
    expect(wholeDaysLeft(new Date("2026-12-28T10:00:00Z"), now)).toBe(1)
  })
})

describe("distinctResources", () => {
  test("a shared budget is one resource; disagreeing amounts count the larger", () => {
    const distinct = distinctResources([
      resource("google:1:budget:9", 5000n),
      resource("google:1:budget:9", 5000n),
      resource("meta:a:campaign:1", 100n),
      resource("meta:a:campaign:1", 300n),
    ])
    expect([...distinct.entries()]).toEqual([
      ["google:1:budget:9", 5000n],
      ["meta:a:campaign:1", 300n],
    ])
  })
})

describe("judgeCommittedExposure", () => {
  test("no maximum and no baseline: nothing is refused and nothing warns", () => {
    const verdict = judge({ newlyOn: [resource("a", 10_000_000n)] })
    expect(verdict).toMatchObject({ refused: null, warning: false })
  })

  test("a single resource above the enforced maximum is refused", () => {
    const verdict = judge({
      settings: { ...settings, maximums: { USD: "100" } },
      newlyOn: [resource("a", 10_001n)],
    })
    expect(verdict.refused).toBe("aboveMaximum")
  })

  test("ten small resources cannot get past the maximum: the 24-hour total is judged", () => {
    const small = Array.from({ length: 10 }, (_, index) =>
      resource(`window-${index}`, 2_000n),
    )
    const verdict = judge({
      settings: { ...settings, maximums: { USD: "100" } },
      window: small,
      newlyOn: [resource("new", 2_000n)],
    })
    expect(verdict.refused).toBe("aboveMaximum")
    expect(verdict.windowTotalMinor).toBe(22_000n)
  })

  test("a reservation of the same resource is counted once with its activation", () => {
    const verdict = judge({
      settings: { ...settings, maximums: { USD: "100" } },
      window: [resource("meta:a:campaign:1", 8_000n)],
      newlyOn: [resource("meta:a:campaign:1", 8_000n)],
    })
    expect(verdict.refused).toBeNull()
    expect(verdict.windowTotalMinor).toBe(8_000n)
  })

  test("a maximum that cannot be read or a budget that cannot be brought to daily terms is refused when a maximum exists", () => {
    expect(
      judge({
        settings: { ...settings, maximums: { USD: "abc" } },
        newlyOn: [resource("a", 1n)],
      }).refused,
    ).toBe("maximumUnverifiable")
    expect(
      judge({
        settings: { ...settings, maximums: { USD: "100" } },
        newlyOn: [resource("a", 1n)],
        hasUnverifiable: true,
      }).refused,
    ).toBe("maximumUnverifiable")
    expect(
      judge({ newlyOn: [resource("a", 1n)], hasUnverifiable: true }).refused,
    ).toBeNull()
  })

  test("the warning compares what would be on with the larger of the live total and the 7-day average", () => {
    const live = [resource("meta:a:campaign:1", 10_000n)]
    // 10,000 live; turning on another 10,000 is exactly 2x: not above the ratio.
    expect(
      judge({ live, newlyOn: [resource("meta:a:campaign:2", 10_000n)] })
        .warning,
    ).toBe(false)
    expect(
      judge({ live, newlyOn: [resource("meta:a:campaign:2", 10_001n)] })
        .warning,
    ).toBe(true)
    // A 7-day average above the live total raises the baseline.
    expect(
      judge({
        live,
        averageDailySpendMinor: 20_000n,
        newlyOn: [resource("meta:a:campaign:2", 20_000n)],
      }).warning,
    ).toBe(false)
  })

  test("turning on what is already on does not warn", () => {
    const live = [resource("meta:a:campaign:1", 10_000n)]
    expect(
      judge({
        live,
        averageDailySpendMinor: 1n,
        newlyOn: [resource("meta:a:campaign:1", 10_000n)],
      }).warning,
    ).toBe(false)
  })

  test("a shared budget on two campaigns counts once in the total", () => {
    const verdict = judge({
      live: [],
      newlyOn: [
        resource("google:1:budget:9", 5_000n),
        resource("google:1:budget:9", 5_000n),
      ],
    })
    expect(verdict.committedAfterMinor).toBe(5_000n)
  })
})
