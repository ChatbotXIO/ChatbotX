import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  enabled: true,
  credential: "cred-google" as string | undefined,
  account: null as unknown,
  claim: null as unknown,
  gate: null as unknown,
  heartbeatOk: true,
  read: vi.fn(),
  applied: null as unknown,
  claimRun: vi.fn(),
  settleRun: vi.fn(),
  heartbeat: vi.fn(),
  readInventoryGate: vi.fn(),
  requestReconcile: vi.fn(),
  clearReconcile: vi.fn(),
  applyTargetedInventory: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-sync/keys", () => ({
  isAdsChangeFeedEnabled: () => state.enabled,
}))
vi.mock("../src/ads-sync/enabled-networks", () => ({
  resolveSyncCredentials: () =>
    Promise.resolve(
      new Map(state.credential ? [["google", state.credential]] : []),
    ),
}))
vi.mock("../src/ads-sync/adapters/google-changes", () => ({
  readChangedInventory: state.read,
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  advertisingInventoryRepository: {
    findAccount: () => Promise.resolve(state.account),
  },
  advertisingChangeFeedRepository: {
    claimRun: state.claimRun,
    settleRun: state.settleRun,
    heartbeat: state.heartbeat,
    readInventoryGate: state.readInventoryGate,
    requestReconcile: state.requestReconcile,
    clearReconcile: state.clearReconcile,
  },
  advertisingSyncRepository: {
    applyTargetedInventory: state.applyTargetedInventory,
  },
}))

const { runChangePoll, isReconcileCovered } = await import(
  "../src/ads-sync/change-feed/change-poll"
)

const input = {
  workspaceId: "w1",
  advertisingAccountId: "acc-1",
  queueToken: "tok-1",
}
const HOUR_MS = 3_600_000

const noChange = {
  outcome: "read",
  campaigns: [],
  adSets: [],
  ads: [],
  removed: { campaignKeys: [], adSetKeys: [], adKeys: [] },
  changedCount: 0,
  needsReconcile: false,
  requestCount: 1,
}
const oneAdChanged = {
  ...noChange,
  ads: [{ key: "1~1" }],
  changedCount: 1,
  requestCount: 4,
}

const settled = () => state.settleRun.mock.calls[0]?.[0]

beforeEach(() => {
  state.enabled = true
  state.credential = "cred-google"
  state.account = {
    id: "acc-1",
    network: "google",
    accountKey: "1234567890",
    currency: "USD",
    timezone: "Asia/Ho_Chi_Minh",
    lifecycle: "active",
    tombstonedAt: null,
  }
  state.claim = {
    completedThrough: new Date(Date.now() - 12 * 60_000),
    pollIntervalMinutes: 10,
    reconcileAfterGeneration: null,
    attempts: 1,
  }
  state.claimRun
    .mockReset()
    .mockImplementation(() => Promise.resolve(state.claim))
  state.settleRun.mockReset().mockResolvedValue(true)
  state.heartbeat.mockReset().mockResolvedValue(true)
  state.readInventoryGate.mockReset().mockResolvedValue({
    status: "idle",
    generation: 5,
    cadenceMinutes: 1440,
    lastAttemptAt: new Date(Date.now() - 1000),
    lastSuccessAt: new Date(),
    lastErrorCategory: null,
  })
  state.requestReconcile.mockReset().mockResolvedValue(true)
  state.clearReconcile.mockReset().mockResolvedValue(true)
  state.applyTargetedInventory
    .mockReset()
    .mockResolvedValue({ applied: true, unresolvedCount: 0 })
  state.read.mockReset().mockResolvedValue(noChange)
})

describe("runChangePoll", () => {
  test("a duplicate or late job (no queued poll under its token) runs nothing", async () => {
    state.claim = null
    expect(await runChangePoll(input)).toBe(false)
    expect(state.read).not.toHaveBeenCalled()
    expect(state.settleRun).not.toHaveBeenCalled()
  })

  test("an empty window completes: the watermark moves to the end of the window and the wait doubles", async () => {
    expect(await runChangePoll(input)).toBe(true)
    expect(state.applyTargetedInventory).not.toHaveBeenCalled()
    const outcome = settled().outcome
    expect(outcome).toMatchObject({
      kind: "success",
      foundChanges: false,
      pollIntervalMinutes: 20,
    })
    const window = state.read.mock.calls[0]?.[0].window
    expect(outcome.completedThrough).toEqual(window.to)
  })

  test("a changed ad is written fenced by the generation read before the first request; the next poll comes soon", async () => {
    state.read.mockResolvedValue(oneAdChanged)
    await runChangePoll(input)
    expect(state.applyTargetedInventory).toHaveBeenCalledWith(
      expect.objectContaining({ expectedGeneration: 5, ads: [{ key: "1~1" }] }),
    )
    expect(settled().outcome).toMatchObject({
      kind: "success",
      foundChanges: true,
      pollIntervalMinutes: 10,
    })
  })

  test("a full pass in between refuses the write: the window is NOT completed, the poll comes back in minutes", async () => {
    state.read.mockResolvedValue(oneAdChanged)
    state.applyTargetedInventory.mockResolvedValue({
      applied: false,
      reason: "fullPassActive",
    })
    await runChangePoll(input)
    expect(settled().outcome).toMatchObject({ kind: "later", waitReason: null })
    expect(state.requestReconcile).not.toHaveBeenCalled()
  })

  test("a lost claim at write time ends the poll without settling over the successor", async () => {
    state.read.mockResolvedValue(oneAdChanged)
    state.applyTargetedInventory.mockResolvedValue({
      applied: false,
      reason: "notOwner",
    })
    expect(await runChangePoll(input)).toBe(true)
    expect(state.settleRun).not.toHaveBeenCalled()
  })

  test("a cut list is written, a reconcile is requested after the generation read first, and the window still completes", async () => {
    state.read.mockResolvedValue({
      ...oneAdChanged,
      needsReconcile: true,
    })
    await runChangePoll(input)
    expect(state.requestReconcile).toHaveBeenCalledWith(
      expect.objectContaining({ afterGeneration: 5 }),
    )
    expect(settled().outcome).toMatchObject({ kind: "success" })
  })

  test("children the write could not place ask for a reconcile too", async () => {
    state.read.mockResolvedValue(oneAdChanged)
    state.applyTargetedInventory.mockResolvedValue({
      applied: true,
      unresolvedCount: 2,
    })
    await runChangePoll(input)
    expect(state.requestReconcile).toHaveBeenCalled()
  })

  test("a window older than 80 days is not polled: a reconcile is requested and the watermark jumps", async () => {
    state.claim = {
      completedThrough: new Date(Date.now() - 100 * 24 * HOUR_MS),
      pollIntervalMinutes: 10,
      reconcileAfterGeneration: null,
      attempts: 1,
    }
    await runChangePoll(input)
    expect(state.read).not.toHaveBeenCalled()
    expect(state.requestReconcile).toHaveBeenCalled()
    expect(settled().outcome).toMatchObject({ kind: "success" })
  })

  describe("failures never become permanent", () => {
    test("a closed gate or a throttle is 'later' with its reason, the watermark untouched", async () => {
      state.read.mockResolvedValue({
        outcome: "failed",
        failure: {
          category: "throttled",
          retryAfterSeconds: 600,
          waitReason: "budget",
        },
      })
      const before = Date.now()
      await runChangePoll(input)
      const outcome = settled().outcome
      expect(outcome).toMatchObject({ kind: "later", waitReason: "budget" })
      expect(outcome.nextPollAt.getTime()).toBeGreaterThanOrEqual(
        before + 600_000,
      )
      expect(state.applyTargetedInventory).not.toHaveBeenCalled()
    })

    test("a temporary error backs off and is tried again", async () => {
      state.read.mockResolvedValue({
        outcome: "failed",
        failure: { category: "transient" },
      })
      const before = Date.now()
      await runChangePoll(input)
      const outcome = settled().outcome
      expect(outcome).toMatchObject({ kind: "failure", category: "transient" })
      expect(outcome.nextPollAt.getTime()).toBeGreaterThan(before)
      expect(outcome.nextPollAt.getTime()).toBeLessThanOrEqual(before + HOUR_MS)
    })

    test("a connection problem is recorded and looked at again in an hour, not parked forever", async () => {
      state.read.mockResolvedValue({
        outcome: "failed",
        failure: { category: "reconnectRequired" },
      })
      const before = Date.now()
      await runChangePoll(input)
      const outcome = settled().outcome
      expect(outcome.kind).toBe("failure")
      expect(outcome.nextPollAt.getTime()).toBeGreaterThanOrEqual(
        before + HOUR_MS,
      )
    })

    test("an unexpected crash is a failure with a backoff, not an unhandled stop", async () => {
      state.read.mockRejectedValue(new Error("boom"))
      await runChangePoll(input)
      expect(settled().outcome).toMatchObject({
        kind: "failure",
        category: "unknown",
      })
    })
  })

  describe("when there is nothing to poll", () => {
    test.each([
      ["the emergency switch is off", () => (state.enabled = false)],
      [
        "the workspace resolves no Google credential",
        () => (state.credential = undefined),
      ],
      [
        "the account has no time zone to ask in",
        () =>
          (state.account = { ...(state.account as object), timezone: null }),
      ],
      [
        "the time zone is unknown",
        () =>
          (state.account = {
            ...(state.account as object),
            timezone: "Not/AZone",
          }),
      ],
      [
        "the account is not active",
        () =>
          (state.account = {
            ...(state.account as object),
            lifecycle: "accessLost",
          }),
      ],
    ])("%s: it looks again in an hour and reads nothing", async (_name, arrange) => {
      arrange()
      const before = Date.now()
      await runChangePoll(input)
      expect(state.read).not.toHaveBeenCalled()
      const outcome = settled().outcome
      expect(outcome.kind).toBe("idle")
      expect(outcome.nextPollAt.getTime()).toBeGreaterThanOrEqual(
        before + HOUR_MS,
      )
    })

    test("no clean inventory yet, or the scheduled pass waits for budget: nothing to refresh, look again later", async () => {
      state.readInventoryGate.mockResolvedValue({
        status: "idle",
        generation: 1,
        cadenceMinutes: null,
        lastAttemptAt: new Date(Date.now() - 1000),
        lastSuccessAt: new Date(),
        lastErrorCategory: null,
      })
      await runChangePoll(input)
      expect(state.read).not.toHaveBeenCalled()
      expect(settled().outcome.kind).toBe("idle")
    })

    test("a full pass is running: wait two minutes, nothing is read or written", async () => {
      state.readInventoryGate.mockResolvedValue({
        status: "running",
        generation: 6,
        cadenceMinutes: 1440,
        lastAttemptAt: new Date(Date.now() - 1000),
        lastSuccessAt: new Date(),
        lastErrorCategory: null,
      })
      await runChangePoll(input)
      expect(state.read).not.toHaveBeenCalled()
      expect(settled().outcome).toMatchObject({ kind: "later" })
    })

    test("the interval has grown to the scheduled cadence: it waits for the scheduled pass and starts fast again (never an absorbing state)", async () => {
      state.readInventoryGate.mockResolvedValue({
        status: "idle",
        generation: 5,
        cadenceMinutes: 60,
        lastAttemptAt: new Date(Date.now() - 1000),
        lastSuccessAt: new Date(),
        lastErrorCategory: null,
      })
      state.claim = {
        ...(state.claim as object),
        pollIntervalMinutes: 80,
      }
      const before = Date.now()
      await runChangePoll(input)
      expect(state.read).not.toHaveBeenCalled()
      const outcome = settled().outcome
      expect(outcome).toMatchObject({ kind: "idle", pollIntervalMinutes: 10 })
      expect(outcome.nextPollAt.getTime()).toBeGreaterThanOrEqual(
        before + HOUR_MS,
      )
    })
  })

  test("an outstanding reconcile is dropped once a complete pass above its generation ended cleanly", async () => {
    state.claim = { ...(state.claim as object), reconcileAfterGeneration: 4 }
    await runChangePoll(input)
    expect(state.clearReconcile).toHaveBeenCalled()
  })

  test("an outstanding reconcile stays while the covering pass has not happened", async () => {
    state.claim = { ...(state.claim as object), reconcileAfterGeneration: 5 }
    await runChangePoll(input)
    expect(state.clearReconcile).not.toHaveBeenCalled()
  })
})

describe("isReconcileCovered", () => {
  const gate = {
    status: "idle" as const,
    generation: 6,
    cadenceMinutes: 60,
    lastAttemptAt: new Date(Date.now() - 1000),
    lastSuccessAt: new Date(),
    lastErrorCategory: null,
  }

  test("a clean pass above the recorded generation covers it", () => {
    expect(isReconcileCovered({ gate, afterGeneration: 5 })).toBe(true)
  })

  test.each([
    [
      "a pass that started before the window (same generation)",
      { generation: 5 },
    ],
    ["a pass still running", { status: "running" as const }],
    ["a partial or failed pass", { lastErrorCategory: "tooLarge" as const }],
    [
      "a later pass that was claimed and then lost or retired (the success is an older pass's)",
      { lastAttemptAt: new Date(Date.now() + 60_000) },
    ],
  ])("%s does not", (_name, over) => {
    expect(
      isReconcileCovered({ gate: { ...gate, ...over }, afterGeneration: 5 }),
    ).toBe(false)
  })
})
