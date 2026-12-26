import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  clockMs: 0,
  gateAttempt: "locked" as "locked" | "busy" | "purging",
  changes: [] as {
    id: string
    subjectKey: string
    kind: "rejected"
    verdict: "failing"
    reasonCode: string
    revision: number
    observedAt: Date
  }[],
  observeFailing: vi.fn(),
  deleteChanges: vi.fn(),
  timeouts: [] as string[],
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (work: (tx: unknown) => Promise<unknown>) => work({}) },
}))
vi.mock("@chatbotx.io/database/statement-timeout", () => ({
  setLocalStatementTimeout: (_tx: unknown, timeout: string) => {
    state.timeouts.push(`statement:${timeout}`)
  },
  setLocalLockTimeout: (_tx: unknown, timeout: string) => {
    state.timeouts.push(`lock:${timeout}`)
  },
  setLocalTransactionTimeout: (_tx: unknown, timeout: string) => {
    state.timeouts.push(`transaction:${timeout}`)
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  adsAttentionGateRepository: {
    tryLockAccountGate: () => Promise.resolve(state.gateAttempt),
  },
  adsAttentionRepository: {
    takeChanges: (_key: unknown, limit: number) =>
      Promise.resolve(state.changes.slice(0, limit)),
    observeFailing: state.observeFailing,
    observeHealthy: vi.fn(),
    deleteChanges: state.deleteChanges,
  },
}))

const {
  CHANGE_APPLY_TIME_BUDGET_MS,
  applyPendingChangesBatch,
  drainPendingChanges,
} = await import("../src/ads-attention/writer")

const key = {
  workspaceId: "w1",
  network: "meta" as const,
  adAccountKey: "act_1",
}

beforeEach(() => {
  state.clockMs = 1_000_000
  state.gateAttempt = "locked"
  state.timeouts = []
  state.changes = Array.from({ length: 10 }, (_, index) => ({
    id: `change-${index}`,
    subjectKey: `ad:${index}`,
    kind: "rejected",
    verdict: "failing",
    reasonCode: "DISAPPROVED",
    revision: index + 1,
    observedAt: new Date(0),
  }))
  vi.spyOn(Date, "now").mockImplementation(() => state.clockMs)
  // Each change takes over half of the budget: a slow database.
  state.observeFailing.mockReset().mockImplementation(() => {
    state.clockMs += CHANGE_APPLY_TIME_BUDGET_MS / 2 + 1
    return Promise.resolve(true)
  })
  state.deleteChanges.mockReset().mockImplementation((ids: string[]) => {
    state.changes = state.changes.filter((change) => !ids.includes(change.id))
    return Promise.resolve()
  })
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe("applyPendingChangesBatch", () => {
  test("stops at its elapsed-time budget and commits only the prefix it applied", async () => {
    const application = await applyPendingChangesBatch(key)
    expect(application).toEqual({ appliedCount: 2, hasMore: true })
    expect(state.deleteChanges).toHaveBeenCalledWith(
      ["change-0", "change-1"],
      {},
    )
    expect(state.timeouts).toEqual([
      "statement:5s",
      "lock:2s",
      "transaction:10s",
    ])
  })

  test("a single slow change is still applied (progress), then the batch commits", async () => {
    state.observeFailing.mockImplementation(() => {
      state.clockMs += CHANGE_APPLY_TIME_BUDGET_MS * 5
      return Promise.resolve(true)
    })
    expect(await applyPendingChangesBatch(key)).toEqual({
      appliedCount: 1,
      hasMore: true,
    })
  })

  test("a busy gate applies nothing and waits for nobody", async () => {
    state.gateAttempt = "busy"
    expect(await applyPendingChangesBatch(key)).toBeNull()
    expect(state.observeFailing).not.toHaveBeenCalled()
  })

  test("a workspace being purged applies nothing and reports nothing left (its purge removes the changes)", async () => {
    state.gateAttempt = "purging"
    expect(await applyPendingChangesBatch(key)).toEqual({
      appliedCount: 0,
      hasMore: false,
    })
    expect(state.observeFailing).not.toHaveBeenCalled()
    expect(state.deleteChanges).not.toHaveBeenCalled()
  })
})

describe("drainPendingChanges", () => {
  test("keeps committing budget-sized prefixes until nothing is left", async () => {
    expect(await drainPendingChanges(key, Number.MAX_SAFE_INTEGER)).toBe(true)
    expect(state.changes).toEqual([])
    expect(state.deleteChanges).toHaveBeenCalledTimes(5)
  })

  test("switched off (ADS_ATTENTION_ENABLED=false) applies nothing: the changes wait as they are", async () => {
    vi.stubEnv("ADS_ATTENTION_ENABLED", "false")
    try {
      expect(await drainPendingChanges(key, Number.MAX_SAFE_INTEGER)).toBe(
        false,
      )
      expect(state.changes).toHaveLength(10)
      expect(state.deleteChanges).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
