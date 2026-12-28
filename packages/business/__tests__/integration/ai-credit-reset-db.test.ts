// @vitest-environment node

/**
 * The monthly usage reset against a real `UserQuota` row: monthly AI credit
 * restarts with the monthly bot messages on every plan shape, lifetime AI credit
 * never does.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business test:db:parallel ai-credit-reset-db`.
 */

import { isUsageResetDue, usageMonth } from "@chatbotx.io/analytics/mac-period"
import { db, eq } from "@chatbotx.io/database/client"
import { userQuotaRepository } from "@chatbotx.io/database/repositories"
import { userModel, userQuotaModel } from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { userQuotaService } from "../../src/user-quota/service"

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const DAY = 86_400_000
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY)

describe.skipIf(!realDatabaseUrl())("monthly AI credit reset", () => {
  let userId: string

  beforeEach(async () => {
    userId = createId()
    await db.insert(userModel).values({
      id: userId,
      email: `ai-credit-reset-${userId}@example.test`,
      createdAt: daysFromNow(-100),
    })
  })

  afterEach(async () => {
    await userQuotaService.clearLiveCounters(userId)
    await db.delete(userModel).where(eq(userModel.id, userId))
  })

  /** A row whose stamped usage month ended, with both credit parts in use. */
  const seedQuota = async (period: {
    periodStart: Date | null
    periodEnd: Date | null
  }) => {
    await db.insert(userQuotaModel).values({
      userId,
      ...period,
      monthlyBotMessagesPeriodStart: daysFromNow(-65),
      monthlyBotMessagesUsed: 40,
      monthlyAiCreditsLimit: 1000,
      monthlyAiCreditsUsed: 800,
      monthlyAiCreditPlanGranted: 1000,
      monthlyAiCreditPlanOverUsed: 200,
      aiCreditLimit: 5000,
      aiCreditUsed: 300,
    })
  }

  /** The reset exactly as the `syncUserQuota` job decides and applies it. */
  const resetIfDue = async () => {
    const markers = await userQuotaService.getUsageMarkers(userId)
    if (!markers?.usageStart) {
      throw new Error("Expected a stamped quota row")
    }
    const now = new Date()
    const { start } = usageMonth(now, markers)
    const due = isUsageResetDue({
      now,
      monthStart: start,
      stamp: markers.usageStart,
      periodStart: markers.periodStart,
    })
    return (
      due &&
      (await userQuotaService.resetUsageMonth({
        userId,
        previousStart: markers.usageStart,
        usageStart: start,
        macUsed: 0,
      }))
    )
  }

  const counters = () =>
    db.query.userQuotaModel.findFirst({
      where: { userId },
      columns: {
        monthlyBotMessagesUsed: true,
        monthlyAiCreditsUsed: true,
        monthlyAiCreditPlanGranted: true,
        monthlyAiCreditPlanOverUsed: true,
        aiCreditUsed: true,
      },
    })

  test.each([
    ["one-time", { periodStart: daysFromNow(-65), periodEnd: null }],
    ["yearly", { periodStart: daysFromNow(-65), periodEnd: daysFromNow(300) }],
    ["monthly", { periodStart: daysFromNow(-5), periodEnd: daysFromNow(25) }],
    ["Free", { periodStart: null, periodEnd: null }],
  ])("restarts monthly credit and keeps lifetime usage on a %s plan", async (_plan, period) => {
    await seedQuota(period)

    expect(await resetIfDue()).toBe(true)

    expect(await counters()).toEqual({
      monthlyBotMessagesUsed: 0,
      monthlyAiCreditsUsed: 0,
      monthlyAiCreditPlanGranted: 1000,
      monthlyAiCreditPlanOverUsed: 0,
      aiCreditUsed: 300,
    })
    expect(await userQuotaRepository.getAiCredits(userId)).toMatchObject({
      remaining: "5700.000000",
      monthly: { remaining: "1000.000000" },
      lifetime: { remaining: "4700.000000" },
    })
    // The new month is stamped, so the next sync does not reset again.
    expect(await resetIfDue()).toBe(false)
  })

  test("a charge racing the reset is split against exactly one month", async () => {
    await seedQuota({ periodStart: daysFromNow(-65), periodEnd: null })

    const [reset] = await Promise.all([
      resetIfDue(),
      userQuotaRepository.incrementAiCreditUsed(userId, "250.000"),
    ])

    expect(reset).toBe(true)
    const after = await counters()
    // Charge first: the 200 left of the old month, then 50 lifetime, and the
    // reset clears the month. Reset first: all 250 fit in the new month.
    expect([
      [0, 350],
      [250, 300],
    ]).toContainEqual([after?.monthlyAiCreditsUsed, after?.aiCreditUsed])
  })
})
