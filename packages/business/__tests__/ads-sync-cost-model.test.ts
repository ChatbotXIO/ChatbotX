import { describe, expect, test } from "vitest"
import {
  CADENCE_MINUTES,
  countDailyHourlyInsightOperations,
  countDailyInsightOperations,
  countDailyOperations,
  countInventoryRunOperations,
  DAILY_INSIGHT_CADENCE_TIERS,
  fairInventoryDailyBudget,
  getJitterMinutes,
  HOURLY_INSIGHT_CADENCE_TIERS,
  PER_WINDOW_BUDGETS,
  perWindowInventoryBudgets,
  planCadenceLines,
  planCadences,
  sharedCapInventoryBudgets,
} from "../src/ads-sync/cost-model"

const accounts = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    accountKey: `acc-${index}`,
    lastUsedAt: 1_000_000 - index,
  }))

describe("ads sync cost model", () => {
  test("an hourly Google inventory run costs 106 operations a day with the retry allowance", () => {
    expect(
      countDailyOperations(countInventoryRunOperations("google"), 60),
    ).toBe(106)
    expect(
      countDailyOperations(countInventoryRunOperations("google"), 1440),
    ).toBe(5)
  })

  test("the accelerator's slice is taken out of what scheduled inventory is planned against, so polls never crowd it out", () => {
    expect(
      sharedCapInventoryBudgets({
        dailyCap: 12_000,
        workspaceShare: 0.1,
        reservedShare: 0.1,
      }),
    ).toEqual({ workspaceBudget: 480, credentialBudget: 4800 })
  })

  test("the insights plan leaves the accelerator's slice too, so inventory, insights and polls stay under the one shared counter", () => {
    expect(
      sharedCapInventoryBudgets({
        dailyCap: 12_000,
        workspaceShare: 0.1,
        jobClass: "insights",
        reservedShare: 0.1,
      }),
    ).toEqual({ workspaceBudget: 360, credentialBudget: 3600 })
  })

  test("the Basic workspace budget holds the 20-account cap at the daily floor and upgrades the newest first", () => {
    const budgets = sharedCapInventoryBudgets({
      dailyCap: 12_000,
      workspaceShare: 0.1,
    })
    expect(budgets).toEqual({ workspaceBudget: 600, credentialBudget: 6000 })
    const budget = budgets?.workspaceBudget ?? null
    const plan = planCadences({
      accounts: accounts(20),
      runOperations: countInventoryRunOperations("google"),
      dailyBudget: budget,
    })
    expect([...plan.values()].every((cadence) => cadence !== null)).toBe(true)
    expect(plan.get("acc-0")).toBe(60)
    expect(plan.get("acc-19")).toBe(1440)
    const plannedOperations = [...plan.values()].reduce(
      (sum, cadence) =>
        sum +
        countDailyOperations(
          countInventoryRunOperations("google"),
          cadence ?? 1440,
        ),
      0,
    )
    expect(plannedOperations).toBeLessThanOrEqual(600)
  })

  test("an account that does not fit even daily waits instead of failing", () => {
    const plan = planCadences({
      accounts: accounts(3),
      runOperations: 4,
      dailyBudget: 7,
    })
    expect([...plan.values()]).toEqual([1440, null, null])
  })

  test("Meta and TikTok budgets come from their windowed ceilings", () => {
    expect(perWindowInventoryBudgets(PER_WINDOW_BUDGETS.meta)).toEqual({
      workspaceBudget: 9000,
      credentialBudget: 36_000,
    })
    expect(perWindowInventoryBudgets(PER_WINDOW_BUDGETS.tiktok)).toEqual({
      workspaceBudget: 108_000,
      credentialBudget: 432_000,
    })
    expect(
      sharedCapInventoryBudgets({ dailyCap: null, workspaceShare: 0.1 }),
    ).toBeNull()
  })

  test("a workspace plans against an even split of the shared credential, not only its own share", () => {
    const budgets = sharedCapInventoryBudgets({
      dailyCap: 12_000,
      workspaceShare: 0.1,
    })
    const fairBudgetFor = (activeWorkspaceCount: number) =>
      fairInventoryDailyBudget({
        workspaceBudget: budgets?.workspaceBudget ?? 0,
        credentialBudget: budgets?.credentialBudget ?? 0,
        activeWorkspaceCount,
      })
    // One or a few workspaces: their own 600 a day. 100 workspaces share 6,000: 60 each.
    expect(fairBudgetFor(1)).toBe(600)
    expect(fairBudgetFor(10)).toBe(600)
    expect(fairBudgetFor(100)).toBe(60)
    expect(fairBudgetFor(0)).toBe(600)
    // 60 operations a day holds the daily floor of 12 accounts (5 each), not a stampede of hourly runs.
    const plan = planCadences({
      accounts: accounts(20),
      runOperations: countInventoryRunOperations("google"),
      dailyBudget: fairBudgetFor(100),
    })
    expect(
      [...plan.values()].filter((cadence) => cadence === null),
    ).toHaveLength(8)
    expect([...plan.values()].filter((cadence) => cadence === 60)).toHaveLength(
      0,
    )
  })

  test("an unlimited budget gives the fastest cadence", () => {
    const plan = planCadences({
      accounts: accounts(2),
      runOperations: 4,
      dailyBudget: null,
    })
    expect([...plan.values()]).toEqual([CADENCE_MINUTES[0], CADENCE_MINUTES[0]])
  })

  test("jitter stays under a quarter of the cadence", () => {
    expect(getJitterMinutes("acc-1", 60)).toBeLessThan(15)
  })
})

describe("insight cadence lines", () => {
  const dailyLine = (accountKey: string, lastUsedAt: number) => ({
    id: `${accountKey}:daily`,
    lastUsedAt,
    tiers: DAILY_INSIGHT_CADENCE_TIERS,
    costPerDay: (cadenceMinutes: number) =>
      countDailyInsightOperations("meta", cadenceMinutes),
  })
  const hourlyLine = (accountKey: string, lastUsedAt: number) => ({
    id: `${accountKey}:hourly`,
    lastUsedAt,
    tiers: HOURLY_INSIGHT_CADENCE_TIERS,
    isOptional: true,
    costPerDay: (cadenceMinutes: number) =>
      countDailyHourlyInsightOperations("meta", cadenceMinutes),
  })

  test("from a daily cadence on, every run reads the whole correction window; faster, one correction a day is added", () => {
    // Meta: a recent read is 4 operations, a correction-sized read 32.
    expect(countDailyInsightOperations("meta", 1440)).toBe(36)
    expect(countDailyInsightOperations("meta", 60)).toBe(
      Math.ceil((24 * 4 + 32) * 1.1),
    )
    expect(countDailyInsightOperations("meta", 10_080)).toBe(6)
  })

  test("every daily line gets its floor before any hourly line gets anything, whoever was used last", () => {
    const dailyFloor = countDailyInsightOperations("meta", 10_080)
    const cadences = planCadenceLines({
      dailyBudget: dailyFloor * 3 + 5,
      lines: [
        hourlyLine("a", 3),
        dailyLine("a", 3),
        dailyLine("b", 2),
        dailyLine("c", 1),
      ],
    })
    expect(cadences.get("a:hourly")).toBeNull()
    for (const account of ["a", "b", "c"]) {
      expect(cadences.get(`${account}:daily`)).not.toBeNull()
    }
  })

  test("the most recently used account gets the faster cadence with what is left", () => {
    const cadences = planCadenceLines({
      dailyBudget: 200,
      lines: [dailyLine("old", 1), dailyLine("new", 9)],
    })
    expect(cadences.get("new:daily")).toBeLessThan(
      cadences.get("old:daily") ?? 0,
    )
  })

  test("a line that does not fit even at its slowest tier waits, and an unlimited budget gives everyone the fastest", () => {
    expect(
      planCadenceLines({ dailyBudget: 1, lines: [dailyLine("a", 1)] }).get(
        "a:daily",
      ),
    ).toBeNull()
    expect(
      planCadenceLines({ dailyBudget: null, lines: [dailyLine("a", 1)] }).get(
        "a:daily",
      ),
    ).toBe(60)
  })
})
