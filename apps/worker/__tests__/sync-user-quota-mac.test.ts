import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const state = {
  markers: null as Record<string, unknown> | null,
  live: { mac: null as string | null, stamp: null as string | null },
  ledger: 0,
}

const userQuotaService = {
  withUsageLock: vi.fn(
    async (_userId: string, fn: (poolTenantId: string | null) => unknown) =>
      await fn(null),
  ),
  reconcileUserSelfUsage: vi.fn(async () => undefined),
  getLiveMacState: vi.fn(async () => state.live),
  getUsageMarkers: vi.fn(async () => state.markers),
  sumUsageLedger: vi.fn(async () => state.ledger),
  stampUsageMonth: vi.fn(async () => undefined),
  adoptLiveUsage: vi.fn(async (): Promise<string | null> => state.live.mac),
  resetUsageMonth: vi.fn(async () => true),
  replaceLiveUsage: vi.fn(async () => undefined),
  raiseMacUsed: vi.fn(async () => undefined),
  raiseLiveMac: vi.fn(async () => undefined),
  clearLiveCounters: vi.fn(async () => undefined),
  invalidate: vi.fn(async () => undefined),
}

vi.mock("@chatbotx.io/business", () => ({
  userQuotaService,
  tenantService: { findByOwner: vi.fn(async () => undefined) },
  parseLiveCount: (value: string | null) =>
    value === null ? null : Number(value),
}))
vi.mock("@chatbotx.io/analytics", () => ({ macRepository: {} }))
vi.mock("@chatbotx.io/database/client", () => ({
  isForeignKeyViolationError: () => false,
}))
vi.mock("@chatbotx.io/utils", () => ({
  USER_QUOTA_LABEL: "user-quota",
  liveKeyFor: (label: string, id: string) => `${label}-live:${id}`,
}))
vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: vi.fn(async () => ({})) },
}))
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
vi.mock("../src/lib/logger", () => ({ logger }))

const { reconcileUser } = await import(
  "../src/schedule/handlers/sync-user-quota"
)

const date = (value: string) => new Date(`${value}T00:00:00.000Z`)
const iso = (value: string) => date(value).toISOString()

const owner = (
  periodStart: string | null,
  periodEnd: string | null,
  usageStart: string | null,
) => ({
  createdAt: date("2025-03-07"),
  macUsed: 40,
  monthlyBotMessagesUsed: 90,
  periodStart: periodStart ? date(periodStart) : null,
  periodEnd: periodEnd ? date(periodEnd) : null,
  usageStart: usageStart ? date(usageStart) : null,
})

const run = async (now: string) => {
  vi.setSystemTime(date(now))
  await reconcileUser("user-1")
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  state.live = { mac: null, stamp: null }
  state.ledger = 0
})

// `reconcileUser` swallows its errors into the log.
afterEach(() => {
  vi.useRealTimers()
  expect(logger.error).not.toHaveBeenCalled()
})

describe("macUsed restarts every usage month", () => {
  test.each([
    ["monthly", "2026-06-01", "2026-07-01", "2026-05-01", "2026-06-01"],
    ["yearly", "2026-01-01", "2027-01-01", "2026-05-01", "2026-06-01"],
    ["lifetime", "2026-01-01", null, "2026-05-01", "2026-06-01"],
  ])("%s plan restarts from the ledger of the new month", async (_plan, periodStart, periodEnd, stamp, monthStart) => {
    state.markers = owner(periodStart, periodEnd, stamp)
    state.ledger = 2

    await run("2026-06-02")

    expect(userQuotaService.sumUsageLedger).toHaveBeenCalledWith({
      userId: "user-1",
      tenantId: null,
      periodStart: date(monthStart),
    })
    expect(userQuotaService.resetUsageMonth).toHaveBeenCalledWith({
      userId: "user-1",
      previousStart: date(stamp),
      usageStart: date(monthStart),
      macUsed: 2,
    })
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "user-quota: monthly usage reset",
    )
  })

  test("a Free user restarts from the sign-up day, one month after the stamp", async () => {
    state.markers = owner(null, null, "2026-05-07")

    await run("2026-06-06")
    expect(userQuotaService.resetUsageMonth).not.toHaveBeenCalled()

    await run("2026-06-07")
    expect(userQuotaService.resetUsageMonth).toHaveBeenCalledWith(
      expect.objectContaining({ usageStart: date("2026-06-07"), macUsed: 0 }),
    )
  })

  test("a new billing period restarts at once", async () => {
    state.markers = owner("2026-06-10", "2026-07-10", "2026-06-01")

    await run("2026-06-10")

    expect(userQuotaService.resetUsageMonth).toHaveBeenCalledWith(
      expect.objectContaining({ usageStart: date("2026-06-10") }),
    )
  })

  test("a purchase mid-month does not restart again a month after the old stamp", async () => {
    state.markers = owner("2026-06-10", "2027-06-10", "2026-06-10")
    state.live = { mac: "4", stamp: iso("2026-06-10") }

    await run("2026-07-01")

    expect(userQuotaService.resetUsageMonth).not.toHaveBeenCalled()
  })

  test("a missing stamp is set without a reset", async () => {
    state.markers = owner("2026-01-01", null, null)
    state.live = { mac: "41", stamp: iso("2026-01-01") }

    await run("2026-06-02")

    expect(userQuotaService.stampUsageMonth).toHaveBeenCalledWith(
      "user-1",
      date("2026-06-01"),
    )
    expect(userQuotaService.adoptLiveUsage).toHaveBeenCalledWith({
      userId: "user-1",
      expectedStamp: iso("2026-01-01"),
      usageStart: date("2026-06-01"),
    })
    expect(userQuotaService.resetUsageMonth).not.toHaveBeenCalled()
    expect(userQuotaService.raiseMacUsed).toHaveBeenCalledWith({
      userId: "user-1",
      value: 41,
      usageStart: date("2026-06-01"),
    })
  })

  test.each([
    ["an unstamped row", null],
    ["an unstamped live hash", "2026-06-01"],
  ])("adopts nothing for %s when another worker reset the hash first", async (_case, usageStart) => {
    state.markers = owner("2026-01-01", null, usageStart)
    state.live = { mac: "41", stamp: null }
    userQuotaService.adoptLiveUsage.mockResolvedValueOnce(null)

    await run("2026-06-02")

    expect(userQuotaService.adoptLiveUsage).toHaveBeenCalledWith({
      userId: "user-1",
      expectedStamp: null,
      usageStart: date("2026-06-01"),
    })
    // The count read before the reset must not reach the new month.
    expect(userQuotaService.raiseMacUsed).not.toHaveBeenCalled()
  })

  test("a user that no longer exists is skipped and its live key dropped", async () => {
    state.markers = null

    await run("2026-06-02")

    expect(userQuotaService.clearLiveCounters).toHaveBeenCalledWith("user-1")
    expect(userQuotaService.stampUsageMonth).not.toHaveBeenCalled()
    expect(userQuotaService.resetUsageMonth).not.toHaveBeenCalled()
  })
})
