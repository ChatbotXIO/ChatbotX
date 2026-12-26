import { describe, expect, test } from "vitest"
import {
  CADENCE_MINUTES,
  countDailyOperations,
  countInventoryRunOperations,
  fairInventoryDailyBudget,
  getJitterMinutes,
  PER_WINDOW_BUDGETS,
  perWindowInventoryBudgets,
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
