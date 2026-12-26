import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  hasCredential: true,
  insightsOn: true,
  hourlyOn: true,
  account: {} as Record<string, unknown>,
  coverage: null as unknown,
  claim: { generation: 2, cadenceMinutes: 60, attempts: 1 } as unknown,
  read: vi.fn(),
  commitChunk: vi.fn(),
  settleRun: vi.fn(),
  claimRun: vi.fn(),
  retirePass: vi.fn(),
  heartbeat: vi.fn(),
  setAccountCapability: vi.fn(),
  getCurrentInsightCadence: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-sync/enabled-networks", () => ({
  resolveSyncCredentials: () =>
    Promise.resolve(new Map(state.hasCredential ? [["meta", "cred"]] : [])),
}))
vi.mock("../src/ads-sync/credential-scope", () => ({
  forgetConsumerCounts: vi.fn(),
}))
vi.mock("../src/ads-sync/keys", () => ({
  isAdsInsightsEnabled: () => state.insightsOn,
  isAdsHourlyInsightsEnabled: () => state.hourlyOn,
}))
vi.mock("../src/ads-sync/insights/planning", () => ({
  getCurrentInsightCadence: state.getCurrentInsightCadence,
}))
vi.mock("../src/ads-sync/insights/adapters", () => ({
  ADS_INSIGHTS_ADAPTERS: {
    meta: {
      hourlyLevel: "ad",
      maxDaysPerRead: { daily: 7, hourly: 1 },
      correctionWindowDays: 28,
      readInsights: state.read,
    },
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  CORRECTION_CURSOR_MAX_AGE_MS: 24 * 60 * 60 * 1000,
  advertisingInventoryRepository: {
    findAccount: () => Promise.resolve(state.account),
    setAccountCredential: vi.fn(),
    listAccessPaths: () => Promise.resolve([]),
    setAccountCapability: state.setAccountCapability,
  },
  advertisingInsightRepository: {
    findCoverage: () => Promise.resolve(state.coverage),
    commitChunk: state.commitChunk,
  },
  advertisingSyncRepository: {
    claimRun: state.claimRun,
    heartbeat: state.heartbeat,
    settleRun: state.settleRun,
    retirePass: state.retirePass,
  },
}))

const { runInsights } = await import("../src/ads-sync/insights/run")

const input = {
  workspaceId: "w1",
  advertisingAccountId: "acc-1",
  kind: "insightsDaily",
  queueToken: "tok-1",
}
const row = (localDate: string, localHour: number | null = null) => ({
  entityKey: "ad-1",
  localDate,
  localHour,
  metrics: { spend: "1.000000000" },
})
const settled = () => state.settleRun.mock.calls[0]?.[0]

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-26T10:20:00Z"))
  state.hasCredential = true
  state.insightsOn = true
  state.hourlyOn = true
  state.account = {
    id: "acc-1",
    network: "meta",
    accountKey: "act_1",
    currency: "USD",
    timezone: "Asia/Ho_Chi_Minh",
    lifecycle: "active",
    tombstonedAt: null,
    credentialId: "cred",
    capabilities: {},
  }
  state.coverage = null
  state.claim = { generation: 2, cadenceMinutes: 60, attempts: 1 }
  state.read.mockReset().mockResolvedValue({ outcome: "complete", rows: [] })
  state.commitChunk
    .mockReset()
    .mockResolvedValue({ applied: true, written: 1, removed: 0 })
  state.settleRun.mockReset().mockResolvedValue(true)
  state.claimRun
    .mockReset()
    .mockImplementation(() => Promise.resolve(state.claim))
  state.retirePass.mockReset()
  state.heartbeat.mockReset().mockResolvedValue(true)
  state.setAccountCapability.mockReset()
  state.getCurrentInsightCadence.mockReset().mockResolvedValue(180)
})

describe("runInsights", () => {
  test("a duplicate or late job (no queued pass under its token) reads nothing", async () => {
    state.claim = null
    expect(await runInsights(input)).toBe(false)
    expect(state.read).not.toHaveBeenCalled()
  })

  test("a first daily load commits each chunk newest first with its claim and settles success at the replanned cadence", async () => {
    state.read.mockImplementation(
      (request: { window: { from: string; to: string } }) =>
        Promise.resolve({
          outcome: "complete",
          rows: [row(request.window.to)],
        }),
    )
    expect(await runInsights(input)).toBe(true)
    expect(state.read.mock.calls.map((call) => call[0].window.to)).toEqual([
      "2026-12-26",
      "2026-12-19",
      "2026-12-12",
      "2026-12-05",
      "2026-11-28",
    ])
    const firstCommit = state.commitChunk.mock.calls[0]?.[0]
    expect(firstCommit).toMatchObject({
      kind: "insightsDaily",
      grain: "daily",
      entityLevel: "ad",
      accountTimezone: "Asia/Ho_Chi_Minh",
      windowStartUtc: new Date("2026-12-19T17:00:00Z"),
      windowEndUtc: new Date("2026-12-26T17:00:00Z"),
    })
    expect(
      state.commitChunk.mock.calls.filter(
        ([chunk]) => chunk.completesCorrection,
      ),
    ).toHaveLength(1)
    // Each committed chunk of the first load leaves the cursor on its first day (Ho Chi Minh midnight).
    expect(firstCommit.correctionCursorAt).toEqual(
      new Date("2026-12-19T17:00:00Z"),
    )
    expect(settled()).toMatchObject({
      kind: "insightsDaily",
      jobSettlement: null,
      outcome: { kind: "success", cadenceMinutes: 180, objectCount: 5 },
    })
  })

  test("a chunk the network found too large is read again in two halves, and a refused request keeps what was committed", async () => {
    state.read
      .mockResolvedValueOnce({
        outcome: "failed",
        failure: { category: "tooLarge" },
      })
      .mockResolvedValueOnce({ outcome: "complete", rows: [] })
      .mockResolvedValueOnce({ outcome: "complete", rows: [] })
      .mockResolvedValue({
        outcome: "failed",
        failure: {
          category: "throttled",
          waitReason: "budget",
          retryAfterSeconds: 60,
        },
      })
    await runInsights(input)
    const windows = state.read.mock.calls.map(
      (call) => `${call[0].window.from}..${call[0].window.to}`,
    )
    expect(windows.slice(0, 3)).toEqual([
      "2026-12-20..2026-12-26",
      "2026-12-23..2026-12-26",
      "2026-12-20..2026-12-22",
    ])
    expect(state.commitChunk).toHaveBeenCalledTimes(2)
    // A closed gate is "later": nothing failed.
    expect(settled().outcome).toMatchObject({
      kind: "later",
      waitReason: "budget",
    })
  })

  test("a one-day chunk that is still too large fails the run with tooLarge", async () => {
    state.read.mockResolvedValue({
      outcome: "failed",
      failure: { category: "tooLarge" },
    })
    await runInsights({ ...input, kind: "insightsHourly" })
    expect(settled().outcome).toMatchObject({
      kind: "failure",
      category: "tooLarge",
    })
  })

  test("a run taken over while reading writes and settles nothing", async () => {
    state.read.mockResolvedValue({ outcome: "superseded" })
    expect(await runInsights(input)).toBe(true)
    expect(state.commitChunk).not.toHaveBeenCalled()
    expect(state.settleRun).not.toHaveBeenCalled()
  })

  test("a chunk the claim no longer owns ends the run without settling the successor's row", async () => {
    state.commitChunk.mockResolvedValue({ applied: false })
    await runInsights(input)
    expect(state.commitChunk).toHaveBeenCalledTimes(1)
    expect(state.settleRun).not.toHaveBeenCalled()
  })

  test("hourly rows land on the account's own hours; a local hour that does not exist is dropped; the running hour is not claimed", async () => {
    state.read.mockImplementation((request: { window: { from: string } }) =>
      Promise.resolve({
        outcome: "complete",
        rows: [row(request.window.from, 3), row("2026-12-01", 3)],
      }),
    )
    await runInsights({ ...input, kind: "insightsHourly" })
    const firstCommit = state.commitChunk.mock.calls[0]?.[0]
    expect(firstCommit.rows).toHaveLength(1)
    expect(firstCommit.rows[0].bucketStart).toEqual(
      new Date("2026-12-25T20:00:00Z"),
    )
    // 10:20 UTC is 17:20 in Ho Chi Minh: the claim stops at 17:00 local.
    expect(firstCommit.claimed.to).toEqual(new Date("2026-12-26T10:00:00Z"))
    expect(state.setAccountCapability).toHaveBeenCalledWith(
      expect.objectContaining({
        capability: "hourlyInsights",
        value: "available",
      }),
    )
  })

  test("a hard error never marks the hourly numbers unavailable", async () => {
    state.read.mockResolvedValue({
      outcome: "failed",
      failure: { category: "invalidRequest" },
    })
    await runInsights({ ...input, kind: "insightsHourly" })
    expect(state.setAccountCapability).not.toHaveBeenCalled()
    expect(settled().outcome).toMatchObject({
      kind: "failure",
      category: "invalidRequest",
    })
  })

  test("an account without a valid time zone stores nothing and fails as an invalid request", async () => {
    state.account = { ...state.account, timezone: null }
    await runInsights(input)
    expect(state.read).not.toHaveBeenCalled()
    expect(settled().outcome).toMatchObject({
      kind: "failure",
      category: "invalidRequest",
    })
  })

  test("the emergency switch retires the pass without reading", async () => {
    state.hourlyOn = false
    expect(await runInsights({ ...input, kind: "insightsHourly" })).toBe(false)
    expect(state.retirePass).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "insightsHourly", queueToken: "tok-1" }),
    )
    expect(state.claimRun).not.toHaveBeenCalled()
  })

  test("a failing replan keeps the stored cadence: the paid chunks are not discarded", async () => {
    state.getCurrentInsightCadence.mockRejectedValue(new Error("redis down"))
    await runInsights(input)
    expect(settled().outcome).toMatchObject({
      kind: "success",
      cadenceMinutes: 60,
    })
  })

  test("a crash is settled as an unknown failure with a backoff, never thrown", async () => {
    state.read.mockRejectedValue(new Error("boom"))
    await expect(runInsights(input)).resolves.toBe(true)
    expect(settled().outcome).toMatchObject({
      kind: "failure",
      category: "unknown",
    })
  })
})
