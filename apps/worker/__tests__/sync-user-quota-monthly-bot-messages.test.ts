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

describe("monthlyBotMessagesUsed shares the usage month", () => {
  test("does not restart within the stamped month", async () => {
    state.markers = owner("2026-01-01", null, "2026-06-01")
    state.live = { mac: "40", stamp: iso("2026-06-01") }

    await run("2026-06-20")

    expect(userQuotaService.resetUsageMonth).not.toHaveBeenCalled()
    expect(userQuotaService.replaceLiveUsage).not.toHaveBeenCalled()
  })

  test("restarts a day-31 cycle only when the billing period renews", async () => {
    state.markers = owner("2026-02-28", "2026-03-31", "2026-02-28")

    await run("2026-03-30")
    expect(userQuotaService.resetUsageMonth).not.toHaveBeenCalled()

    state.markers = owner("2026-03-31", "2026-04-30", "2026-02-28")
    await run("2026-03-31")
    expect(userQuotaService.resetUsageMonth).toHaveBeenCalledWith(
      expect.objectContaining({ usageStart: date("2026-03-31") }),
    )
  })

  test("a crash after the DB reset heals both live counters from the DB", async () => {
    state.markers = {
      ...owner("2026-06-01", "2026-07-01", "2026-06-01"),
      macUsed: 1,
      monthlyBotMessagesUsed: 3,
    }
    state.live = { mac: "40", stamp: iso("2026-05-01") }

    await run("2026-06-02")

    expect(userQuotaService.replaceLiveUsage).toHaveBeenCalledWith({
      userId: "user-1",
      expectedStamp: iso("2026-05-01"),
      usageStart: date("2026-06-01"),
      macUsed: 1,
      monthlyBotMessagesUsed: 3,
    })
    expect(userQuotaService.raiseMacUsed).not.toHaveBeenCalled()
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1" }),
      "user-quota: live usage counters restored from the database",
    )
  })

  test("a reset another worker made first is not logged again", async () => {
    state.markers = owner("2026-06-01", "2026-07-01", "2026-05-01")
    userQuotaService.resetUsageMonth.mockResolvedValueOnce(false)

    await run("2026-06-02")

    expect(logger.info).not.toHaveBeenCalled()
  })
})
