import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  setAccountCredential: vi.fn(),
  forgetConsumerCounts: vi.fn(),
  gate: true,
  account: {
    id: "acc-1",
    network: "meta",
    accountKey: "act_1",
    currency: "USD",
    lifecycle: "active",
    tombstonedAt: null,
  } as unknown,
  claim: { generation: 3, cadenceMinutes: 60, attempts: 1 } as unknown,
  heartbeatOk: true,
  applied: true,
  settled: true,
  read: vi.fn(),
  settleRun: vi.fn(),
  applyInventoryPass: vi.fn(),
  claimRun: vi.fn(),
  retirePass: vi.fn(),
  startJobs: vi.fn(),
  heartbeat: vi.fn(),
  getCurrentCadence: vi.fn(),
  lockAccountGateById: vi.fn(),
  recordInventoryPassAttention: vi.fn(),
  drainPendingChanges: vi.fn(),
  calls: [] as string[],
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.calls.push("begin")
      const result = await fn({ name: "tx" })
      state.calls.push("commit")
      return result
    },
  },
}))
vi.mock("@chatbotx.io/database/statement-timeout", () => ({
  withLocalStatementTimeout: (
    _tx: unknown,
    _timeout: string,
    work: () => Promise<unknown>,
  ) => work(),
}))
vi.mock("../src/ads-attention/inventory-pass", () => ({
  recordInventoryPassAttention: state.recordInventoryPassAttention,
}))
vi.mock("../src/ads-attention/writer", () => ({
  drainPendingChanges: state.drainPendingChanges,
}))
vi.mock("../src/ads-sync/enabled-networks", () => ({
  resolveSyncCredentials: () =>
    Promise.resolve(new Map(state.gate ? [["meta", "cred-meta"]] : [])),
}))
vi.mock("../src/ads-sync/planning", () => ({
  getCurrentCadence: state.getCurrentCadence,
}))
vi.mock("../src/ads-sync/credential-scope", () => ({
  forgetConsumerCounts: state.forgetConsumerCounts,
}))
vi.mock("../src/ads-sync/adapters", () => ({
  ADS_INVENTORY_ADAPTERS: { meta: { readInventory: state.read } },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  adsAttentionGateRepository: {
    lockAccountGateById: state.lockAccountGateById,
  },
  advertisingInventoryRepository: {
    findAccount: () => Promise.resolve(state.account),
    setAccountCredential: state.setAccountCredential,
    listAccessPaths: () =>
      Promise.resolve([
        {
          status: "active",
          authorizationKind: "facebookAdsWorkspace",
          authorizationId: "src-1",
          loginCustomerId: null,
        },
      ]),
  },
  advertisingSyncRepository: {
    claimRun: state.claimRun,
    startJobs: state.startJobs,
    heartbeat: state.heartbeat,
    settleRun: state.settleRun,
    applyInventoryPass: state.applyInventoryPass,
    retirePass: state.retirePass,
  },
}))

const { runInventory } = await import("../src/ads-sync/inventory-run")

const input = {
  workspaceId: "w1",
  advertisingAccountId: "acc-1",
  queueToken: "tok-1",
}
const complete = {
  outcome: "complete",
  campaigns: [{}],
  adSets: [{}],
  ads: [{}, {}],
  unreadFields: { campaign: ["startAt"], adSet: [] },
}

const lastSettleRunInput = () => state.settleRun.mock.calls[0]?.[0]

beforeEach(() => {
  state.gate = true
  state.account = {
    id: "acc-1",
    network: "meta",
    accountKey: "act_1",
    currency: "USD",
    lifecycle: "active",
    tombstonedAt: null,
    credentialId: "cred-meta",
  }
  state.setAccountCredential.mockReset()
  state.forgetConsumerCounts.mockReset()
  state.claim = { generation: 3, cadenceMinutes: 60, attempts: 1 }
  state.read.mockReset().mockResolvedValue(complete)
  state.settleRun.mockReset().mockResolvedValue(true)
  state.calls = []
  state.applyInventoryPass.mockReset().mockImplementation(() => {
    state.calls.push("apply")
    return Promise.resolve({
      applied: true,
      tombstonedCount: 0,
      accountKey: { workspaceId: "w1", network: "meta", adAccountKey: "act_1" },
      storedKeys: { campaign: [], adSet: [], ad: [] },
      unstoredKeys: { campaign: [], adSet: [], ad: [] },
      tombstonedKeys: { campaign: [], adSet: [], ad: [] },
    })
  })
  state.lockAccountGateById.mockReset().mockImplementation(() => {
    state.calls.push("gate")
    return Promise.resolve({})
  })
  state.recordInventoryPassAttention.mockReset().mockImplementation(() => {
    state.calls.push("attention")
    return Promise.resolve(0)
  })
  state.drainPendingChanges.mockReset().mockImplementation(() => {
    state.calls.push("drain")
    return Promise.resolve(true)
  })
  state.claimRun
    .mockReset()
    .mockImplementation(() => Promise.resolve(state.claim))
  state.retirePass.mockReset()
  state.startJobs.mockReset().mockResolvedValue(true)
  state.heartbeat.mockReset().mockResolvedValue(true)
  state.getCurrentCadence.mockReset().mockResolvedValue(60)
})

describe("runInventory", () => {
  test("a duplicate or late job (no queued pass under its token) runs nothing", async () => {
    state.claim = null
    expect(await runInventory(input)).toBe(false)
    expect(state.read).not.toHaveBeenCalled()
    expect(state.settleRun).not.toHaveBeenCalled()
  })

  test("a pass hands the fence the moment it began reading and what its reader does not read, and the reader the account's time zone", async () => {
    state.account = { ...state.account, timezone: "Asia/Bangkok" }
    const before = Date.now()
    expect(await runInventory(input)).toBe(true)
    const passInput = state.applyInventoryPass.mock.calls[0]?.[0]
    // Taken before the read, so before the pass is applied (`now`).
    expect(passInput.observedAt.getTime()).toBeGreaterThanOrEqual(before)
    expect(passInput.observedAt.getTime()).toBeLessThanOrEqual(
      passInput.now.getTime(),
    )
    expect(passInput.unreadFields).toEqual(complete.unreadFields)
    expect(state.read).toHaveBeenCalledWith(
      expect.objectContaining({ timezone: "Asia/Bangkok" }),
    )
  })

  test("a complete pass is written and settles success with its jobs", async () => {
    expect(await runInventory(input)).toBe(true)
    expect(state.applyInventoryPass).toHaveBeenCalledWith(
      expect.objectContaining({ isComplete: true }),
      { name: "tx" },
    )
    expect(lastSettleRunInput()).toMatchObject({
      outcome: { kind: "success", objectCount: 4 },
      jobSettlement: { status: "succeeded", objectCount: 4 },
      lostAccessCategory: null,
    })
  })

  test("the pass and its attention changes are written in one transaction under the account's gate; the changes are applied after the settlement", async () => {
    state.settleRun.mockImplementation(() => {
      state.calls.push("settle")
      return Promise.resolve(true)
    })
    await runInventory(input)
    expect(state.calls).toEqual([
      "begin",
      "gate",
      "apply",
      "attention",
      "commit",
      "settle",
      "drain",
    ])
    expect(state.recordInventoryPassAttention).toHaveBeenCalledWith(
      { name: "tx" },
      expect.objectContaining({
        accountKey: {
          workspaceId: "w1",
          network: "meta",
          adAccountKey: "act_1",
        },
        isComplete: true,
      }),
    )
  })

  test("a failed drain of the attention changes only logs: the pass stays settled (the health scanner applies them)", async () => {
    state.drainPendingChanges.mockRejectedValue(new Error("lock timeout"))
    expect(await runInventory(input)).toBe(true)
    expect(lastSettleRunInput()).toMatchObject({
      outcome: { kind: "success" },
    })
  })

  test("the next time comes from the cadence replanned now (the share shrank as workspaces joined), not the one the claim was planned with", async () => {
    state.getCurrentCadence.mockResolvedValue(1440)
    await runInventory(input)
    expect(state.getCurrentCadence).toHaveBeenCalledWith({
      workspaceId: "w1",
      network: "meta",
      credentialId: "cred-meta",
      advertisingAccountId: "acc-1",
    })
    const { outcome } = lastSettleRunInput()
    expect(outcome.cadenceMinutes).toBe(1440)
    expect(outcome.nextSyncAt.getTime() - Date.now()).toBeGreaterThan(
      23 * 60 * 60 * 1000,
    )
  })

  test("a replan that fails never discards a completed read: the inventory is written, the jobs succeed and the next time comes from the stored cadence", async () => {
    state.claim = { generation: 3, cadenceMinutes: 180, attempts: 1 }
    state.getCurrentCadence.mockRejectedValue(new Error("db blip"))
    expect(await runInventory(input)).toBe(true)
    expect(state.applyInventoryPass).toHaveBeenCalledWith(
      expect.objectContaining({ isComplete: true }),
      { name: "tx" },
    )
    const { outcome, jobSettlement } = lastSettleRunInput()
    expect(outcome).toMatchObject({
      kind: "success",
      objectCount: 4,
      cadenceMinutes: 180,
    })
    expect(jobSettlement).toEqual({ status: "succeeded", objectCount: 4 })
    const minutesAhead = (outcome.nextSyncAt.getTime() - Date.now()) / 60_000
    expect(minutesAhead).toBeGreaterThanOrEqual(179)
    expect(minutesAhead).toBeLessThan(180 + 45 + 1)
  })

  test("an account that no longer fits the current share waits for budget: no next time", async () => {
    state.getCurrentCadence.mockResolvedValue(null)
    await runInventory(input)
    expect(lastSettleRunInput()).toMatchObject({
      outcome: { kind: "success", cadenceMinutes: null, nextSyncAt: null },
    })
  })

  test("a cut listing keeps its data, is not a success (no freshness) and fails its jobs as tooLarge", async () => {
    state.read.mockResolvedValue({ ...complete, outcome: "partial" })
    await runInventory(input)
    expect(state.applyInventoryPass).toHaveBeenCalledWith(
      expect.objectContaining({ isComplete: false }),
      { name: "tx" },
    )
    expect(lastSettleRunInput()).toMatchObject({
      outcome: { kind: "partial", objectCount: 4 },
      jobSettlement: { status: "failed", errorCategory: "tooLarge" },
    })
  })

  test("a closed gate (budget, kill switch, Redis down) is later: the run is postponed, nothing fails, the jobs wait", async () => {
    state.read.mockResolvedValue({
      outcome: "failed",
      failure: { category: "throttled", retryAfterSeconds: 120 },
    })
    await runInventory(input)
    expect(lastSettleRunInput()).toMatchObject({
      outcome: { kind: "later" },
      jobSettlement: { status: "requeued" },
      lostAccessCategory: null,
    })
    expect(state.applyInventoryPass).not.toHaveBeenCalled()
  })

  test("a dead authorization fails the jobs and ends the account's access paths in the same settlement", async () => {
    state.read.mockResolvedValue({
      outcome: "failed",
      failure: { category: "reconnectRequired" },
    })
    await runInventory(input)
    expect(lastSettleRunInput()).toMatchObject({
      outcome: { kind: "failure", category: "reconnectRequired" },
      jobSettlement: { status: "failed", errorCategory: "reconnectRequired" },
      lostAccessCategory: "reconnectRequired",
    })
    // Nothing touches the access paths or the jobs outside the fenced settlement.
    expect(state.settleRun).toHaveBeenCalledTimes(1)
  })

  test("a run taken over while reading writes and settles nothing", async () => {
    state.read.mockResolvedValue({ outcome: "superseded" })
    expect(await runInventory(input)).toBe(true)
    expect(state.applyInventoryPass).not.toHaveBeenCalled()
    expect(state.settleRun).not.toHaveBeenCalled()
  })

  test("the heartbeat given to the reader renews the claim and throws once it was lost", async () => {
    let heartbeat: (() => Promise<void>) | undefined
    state.read.mockImplementation(
      (args: { heartbeat: () => Promise<void> }) => {
        heartbeat = args.heartbeat
        return Promise.resolve(complete)
      },
    )
    await runInventory(input)
    await expect(heartbeat?.()).resolves.toBeUndefined()
    state.heartbeat.mockResolvedValue(false)
    await expect(heartbeat?.()).rejects.toMatchObject({
      name: "RunSupersededError",
    })
  })

  test("a reader that throws because the run was taken over ends quietly", async () => {
    state.read.mockImplementation(
      async (args: { heartbeat: () => Promise<void> }) => {
        state.heartbeat.mockResolvedValue(false)
        await args.heartbeat()
      },
    )
    expect(await runInventory(input)).toBe(true)
    expect(state.settleRun).not.toHaveBeenCalled()
  })

  test("the write is refused (claim taken over): no settlement either", async () => {
    state.applyInventoryPass.mockResolvedValue({ applied: false })
    await runInventory(input)
    expect(state.settleRun).not.toHaveBeenCalled()
  })

  test("a crash is settled as a failure of the run, never thrown", async () => {
    state.read.mockRejectedValue(new Error("boom"))
    expect(await runInventory(input)).toBe(true)
    expect(lastSettleRunInput()).toMatchObject({
      outcome: { kind: "failure", category: "unknown" },
    })
  })

  test("a network that is switched off runs nothing: its pass (by this token) is retired with the jobs nobody will run", async () => {
    state.gate = false
    expect(await runInventory(input)).toBe(false)
    expect(state.claimRun).not.toHaveBeenCalled()
    expect(state.retirePass).toHaveBeenCalledWith(
      expect.objectContaining({ queueToken: "tok-1" }),
    )
  })

  test("a worker that lost the run before it could start the jobs reads, writes and settles nothing", async () => {
    state.startJobs.mockResolvedValue(false)
    expect(await runInventory(input)).toBe(true)
    expect(state.read).not.toHaveBeenCalled()
    expect(state.settleRun).not.toHaveBeenCalled()
  })

  test("an account that no longer syncs fails its jobs as permission", async () => {
    state.account = {
      id: "acc-1",
      network: "meta",
      lifecycle: "accessLost",
      tombstonedAt: null,
    }
    await runInventory(input)
    expect(lastSettleRunInput()).toMatchObject({
      outcome: { kind: "failure", category: "permission" },
      jobSettlement: { status: "failed", errorCategory: "permission" },
    })
    expect(state.read).not.toHaveBeenCalled()
  })

  test("an account read through another credential since its last listing moves to it, and both credentials' counts are read again", async () => {
    state.account = {
      ...(state.account as object),
      credentialId: "cred-old",
    }
    await runInventory(input)
    expect(state.setAccountCredential).toHaveBeenCalledWith({
      workspaceId: "w1",
      id: "acc-1",
      credentialId: "cred-meta",
    })
    expect(state.forgetConsumerCounts).toHaveBeenCalledWith([
      { network: "meta", credentialId: "cred-old" },
      { network: "meta", credentialId: "cred-meta" },
    ])
  })

  test("an account already on the credential its workspace resolves is left alone", async () => {
    await runInventory(input)
    expect(state.setAccountCredential).not.toHaveBeenCalled()
  })
})
