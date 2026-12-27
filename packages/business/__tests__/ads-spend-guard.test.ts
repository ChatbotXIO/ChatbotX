import { describe, expect, test } from "vitest"
import {
  budgetFloor,
  formatAmount,
  judgeBudget,
  judgeSpendCap,
  parseAmount,
  parseRatio,
} from "../src/ads-entity-management/spend-guard"

const settings = { warningRatio: "2", maximums: {} as Record<string, string> }
const base = {
  currency: "USD",
  decimals: 2,
  period: "daily" as const,
  current: "100.00",
  dayAgo: null,
  daysLeft: null,
  spent: null,
}

describe("amounts", () => {
  test("exact decimals per currency: more decimals than the currency carries are never rounded", () => {
    expect(parseAmount("12.5", 2)).toBe(1250n)
    expect(parseAmount("12.500", 2)).toBe(1250n)
    expect(parseAmount("12.505", 2)).toBeNull()
    expect(parseAmount("50000", 0)).toBe(50000n)
    expect(parseAmount("50000.5", 0)).toBeNull()
    expect(parseAmount("-1", 2)).toBeNull()
    expect(parseAmount("1e3", 2)).toBeNull()
    expect(formatAmount(1250n, 2)).toBe("12.50")
    expect(formatAmount(5n, 2)).toBe("0.05")
    expect(formatAmount(50000n, 0)).toBe("50000")
  })

  test("a ratio is at least 1 with at most two decimals", () => {
    expect(parseRatio("2")).toBe(200n)
    expect(parseRatio("1.5")).toBe(150n)
    expect(parseRatio("0.9")).toBeNull()
    expect(parseRatio("1.555")).toBeNull()
  })
})

describe("warning ratio", () => {
  test("exactly the ratio does not warn, one unit above does", () => {
    expect(
      judgeBudget({ ...base, target: "200.00", settings }).warnings,
    ).toEqual([])
    expect(
      judgeBudget({ ...base, target: "200.01", settings }).warnings,
    ).toEqual(["overRatio"])
  })

  test("repeated small increases are caught against the value 24 hours ago", () => {
    const verdict = judgeBudget({
      ...base,
      current: "190.00",
      dayAgo: "100.00",
      target: "210.00",
      settings,
    })
    expect(verdict.warnings).toEqual(["overRatioOfDayAgo"])
  })
})

describe("enforced maximum", () => {
  const capped = { ...settings, maximums: { USD: "100" } }

  test("per currency, daily terms, no override", () => {
    expect(
      judgeBudget({ ...base, target: "100.00", settings: capped }).refused,
    ).toBeNull()
    expect(
      judgeBudget({ ...base, target: "100.01", settings: capped }).refused,
    ).toBe("aboveMaximum")
    expect(
      judgeBudget({
        ...base,
        currency: "EUR",
        target: "900.00",
        settings: capped,
      }).refused,
    ).toBeNull()
  })

  test("a lifetime budget: what is still to be spent over the days left", () => {
    const lifetime = {
      ...base,
      period: "lifetime" as const,
      current: "1000.00",
      spent: "300.00",
      daysLeft: 10,
      settings: capped,
    }
    expect(judgeBudget({ ...lifetime, target: "1300.00" }).refused).toBeNull()
    expect(judgeBudget({ ...lifetime, target: "1300.01" }).refused).toBe(
      "aboveMaximum",
    )
    expect(
      judgeBudget({ ...lifetime, daysLeft: null, target: "1000.00" }).refused,
    ).toBe("maximumUnverifiable")
  })
})

describe("spend cap and floor", () => {
  test("removing a cap warns only when there is one; raising warns past the ratio", () => {
    expect(
      judgeSpendCap({ decimals: 2, current: "500.00", target: null, settings }),
    ).toBe("capRemoved")
    expect(
      judgeSpendCap({ decimals: 2, current: null, target: null, settings }),
    ).toEqual([])
    expect(
      judgeSpendCap({
        decimals: 2,
        current: "500.00",
        target: "1000.01",
        settings,
      }),
    ).toEqual(["overRatio"])
    expect(
      judgeSpendCap({
        decimals: 2,
        current: null,
        target: "9999.00",
        settings,
      }),
    ).toEqual([])
  })

  test("110% of what is spent, rounded up to the currency's unit", () => {
    expect(
      budgetFloor({
        decimals: 2,
        budget: "1000.00",
        remaining: "700.00",
        percentAboveSpend: 10,
      }),
    ).toBe("330.00")
    expect(
      budgetFloor({
        decimals: 0,
        budget: "1000",
        remaining: "999",
        percentAboveSpend: 10,
      }),
    ).toBe("2")
    expect(
      budgetFloor({
        decimals: 2,
        budget: "1000.00",
        remaining: null,
        percentAboveSpend: 10,
      }),
    ).toBeNull()
  })
})

describe("hard limits do not depend on the warning", () => {
  test("a ratio that does not parse never switches the enforced maximum off", () => {
    const verdict = judgeBudget({
      ...base,
      target: "1000.00",
      settings: { warningRatio: "0.9", maximums: { USD: "100" } },
    })
    expect(verdict.refused).toBe("aboveMaximum")
  })

  test("a maximum the currency cannot carry refuses instead of letting everything through", () => {
    const verdict = judgeBudget({
      ...base,
      target: "10.00",
      settings: { warningRatio: "2", maximums: { USD: "100.001" } },
    })
    expect(verdict.refused).toBe("maximumUnverifiable")
  })
})
