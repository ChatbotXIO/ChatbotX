import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  /** Workspaces whose accounts are stored (discovered), in order. */
  discovered: [] as string[],
  store: new Map<string, { value: unknown; expiresAt: number }>(),
  countSyncingWorkspaces: vi.fn(),
  failPut: false,
  down: false,
  /** When set, the scanner's grouped count instead of every workspace on `cred-a`. */
  byCredential: null as { credentialId: string; count: number }[] | null,
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    get: (key: string) => {
      if (state.down) {
        return Promise.reject(new Error("Connection is closed"))
      }
      const entry = state.store.get(key)
      return Promise.resolve(
        entry && entry.expiresAt > Date.now() ? entry.value : null,
      )
    },
    claimKey: (key: string, owner: string, ttlInSeconds: number) => {
      if (state.down) {
        return Promise.reject(new Error("Connection is closed"))
      }
      const entry = state.store.get(key)
      if (entry && entry.expiresAt > Date.now()) {
        return Promise.resolve(false)
      }
      state.store.set(key, {
        value: owner,
        expiresAt: Date.now() + ttlInSeconds * 1000,
      })
      return Promise.resolve(true)
    },
    releaseKeyIfOwner: (key: string, owner: string) => {
      const isHeldByOwner = state.store.get(key)?.value === owner
      if (isHeldByOwner) {
        state.store.delete(key)
      }
      return Promise.resolve(isHeldByOwner)
    },
    put: (key: string, value: unknown, ttlInSeconds: number) => {
      if (state.failPut) {
        return Promise.reject(new Error("OOM command not allowed"))
      }
      state.store.set(key, {
        value,
        expiresAt: Date.now() + ttlInSeconds * 1000,
      })
      return Promise.resolve()
    },
  },
}))
vi.mock("../src/ads-sync/enabled-networks", () => ({
  resolveSyncCredentials: () =>
    Promise.resolve(new Map([["google", "cred-a"]])),
}))
vi.mock("../src/ads-sync/adapters", async () => {
  const costModel = await import("../src/ads-sync/cost-model")
  // The Google adapter's own budget rule, for a Basic developer token (12,000 a day, 10% a workspace).
  return {
    ADS_INVENTORY_ADAPTERS: {
      google: {
        runOperations: costModel.countInventoryRunOperations("google"),
        inventoryDailyBudget: (
          _workspaceId: string,
          activeWorkspaceCount: number,
        ) =>
          Promise.resolve(
            costModel.fairInventoryDailyBudget({
              ...(costModel.sharedCapInventoryBudgets({
                dailyCap: 12_000,
                workspaceShare: 0.1,
              }) as { workspaceBudget: number; credentialBudget: number }),
              activeWorkspaceCount,
            }),
          ),
      },
    },
  }
})
vi.mock("@chatbotx.io/database/repositories", () => ({
  advertisingInventoryRepository: {
    listAccounts: ({ workspaceId }: { workspaceId: string }) =>
      Promise.resolve(
        state.discovered.includes(workspaceId)
          ? Array.from({ length: 20 }, (_, index) => ({
              id: `${workspaceId}-acc-${String(index).padStart(2, "0")}`,
              network: "google",
              lifecycle: "active",
              lastReportRequestedAt: null,
            }))
          : [],
      ),
    countSyncingWorkspaces: state.countSyncingWorkspaces,
    countSyncingWorkspacesByCredential: async () =>
      state.byCredential ?? [
        { credentialId: "cred-a", count: await state.countSyncingWorkspaces() },
      ],
  },
}))

const planning = await import("../src/ads-sync/planning")
const { countDailyOperations, countInventoryRunOperations } = await import(
  "../src/ads-sync/cost-model"
)

/** Google Basic: 12,000 a day per credential, the inventory class may use half. */
const INVENTORY_POOL = 6000
const MINUTE_MS = 60_000

const plannedOperations = (cadences: Iterable<number | null>) => {
  let total = 0
  for (const cadence of cadences) {
    total +=
      cadence === null
        ? 0
        : countDailyOperations(
            countInventoryRunOperations("google"),
            cadence as 60 | 180 | 360 | 1440,
          )
  }
  return total
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-26T00:00:00Z") })
  state.discovered = []
  state.store.clear()
  state.failPut = false
  state.down = false
  state.byCredential = null
  state.countSyncingWorkspaces
    .mockReset()
    .mockImplementation(() => Promise.resolve(state.discovered.length))
})

afterEach(() => {
  vi.useRealTimers()
})

describe("ad sync planning against the shared credential budget", () => {
  test("100 Google Basic workspaces discovered one after another: once each account has run one pass, the fleet plans within the 6,000 inventory operations a day, and the fleet count runs once per scanner minute, never per workspace", async () => {
    let scans = 0
    let lastScan = Number.NEGATIVE_INFINITY
    const scanIfDue = async () => {
      if (Date.now() - lastScan >= MINUTE_MS) {
        await planning.refreshConsumerCounts(["google"])
        lastScan = Date.now()
        scans += 1
      }
    }
    const firstPlan = new Map<string, number | null>()
    for (let index = 0; index < 100; index += 1) {
      await scanIfDue()
      const workspaceId = `w${String(index).padStart(3, "0")}`
      state.discovered.push(workspaceId)
      const accounts = await planning.listEligibleAccounts(workspaceId)
      const plan = await planning.planNetworkCadences({
        workspaceId,
        network: "google",
        credentialId: "cred-a",
        accounts,
      })
      for (const [accountId, cadence] of plan) {
        firstPlan.set(accountId, cadence)
      }
      await vi.advanceTimersByTimeAsync(20_000)
    }
    // Planned at discovery with the count of that moment, the early workspaces took far more.
    expect(plannedOperations(firstPlan.values())).toBeGreaterThan(
      INVENTORY_POOL,
    )

    // One cycle later (daily is the slowest cadence), every account that runs a pass is replanned.
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE_MS)
    await scanIfDue()
    const afterOneCycle: (number | null)[] = []
    for (const [accountId, cadence] of firstPlan) {
      if (cadence === null) {
        afterOneCycle.push(null)
        continue
      }
      afterOneCycle.push(
        await planning.getCurrentCadence({
          workspaceId: accountId.slice(0, 4),
          network: "google",
          credentialId: "cred-a",
          advertisingAccountId: accountId,
        }),
      )
    }
    expect(plannedOperations(afterOneCycle)).toBeLessThanOrEqual(INVENTORY_POOL)
    expect(state.countSyncingWorkspaces).toHaveBeenCalledTimes(scans)
    expect(scans).toBeLessThan(100)
  })

  test("without a count from the scanner (cold start), the first planner counts once and the others read its count", async () => {
    state.discovered = ["w000", "w001"]
    for (const workspaceId of state.discovered) {
      await planning.getCurrentCadence({
        workspaceId,
        network: "google",
        credentialId: "cred-a",
        advertisingAccountId: `${workspaceId}-acc-00`,
      })
    }
    expect(state.countSyncingWorkspaces).toHaveBeenCalledTimes(1)
  })

  describe("a missing count is filled once across callers", () => {
    /** A fresh module: the process-local last known count starts empty. */
    const freshPlanning = async () => {
      vi.resetModules()
      return await import("../src/ads-sync/planning")
    }
    const askTwenty = async (
      fresh: Awaited<ReturnType<typeof freshPlanning>>,
    ) => {
      state.discovered = ["w000"]
      // A slow aggregate, so every caller misses before the first count is stored.
      state.countSyncingWorkspaces.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve(state.discovered.length), 50)
          }),
      )
      const answers = Promise.all(
        Array.from({ length: 20 }, () =>
          fresh.getCurrentCadence({
            workspaceId: "w000",
            network: "google",
            credentialId: "cred-a",
            advertisingAccountId: "w000-acc-00",
          }),
        ),
      )
      await vi.runAllTimersAsync()
      return await answers
    }

    test("20 simultaneous misses run the fleet count once: one caller fills it, the others wait for its count", async () => {
      const answers = await askTwenty(await freshPlanning())
      expect(answers.every((cadence) => cadence === answers[0])).toBe(true)
      expect(state.countSyncingWorkspaces).toHaveBeenCalledTimes(1)
    })

    /** Twenty worker processes (isolated modules, shared Redis) missing the count at once, with an aggregate that takes `fillMs`. */
    const askTwentyProcesses = async (fillMs: number) => {
      state.discovered = ["w000"]
      state.countSyncingWorkspaces.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve(state.discovered.length), fillMs)
          }),
      )
      const processes: Awaited<ReturnType<typeof freshPlanning>>[] = []
      for (let index = 0; index < 20; index += 1) {
        processes.push(await freshPlanning())
      }
      const answers = Promise.allSettled(
        processes.map((fresh) =>
          fresh.getCurrentCadence({
            workspaceId: "w000",
            network: "google",
            credentialId: "cred-a",
            advertisingAccountId: "w000-acc-00",
          }),
        ),
      )
      await vi.runAllTimersAsync()
      return await answers
    }

    const pendingErrors = (answers: PromiseSettledResult<unknown>[]) =>
      answers.filter(
        (answer) =>
          answer.status === "rejected" &&
          answer.reason instanceof Error &&
          answer.reason.name === "ConsumerCountPendingError",
      ).length

    test("a fill slower than the wait still aggregates once across processes: the others retry later instead of counting", async () => {
      const answers = await askTwentyProcesses(2500)
      expect(state.countSyncingWorkspaces).toHaveBeenCalledTimes(1)
      expect(answers[0]?.status).toBe("fulfilled")
      expect(pendingErrors(answers)).toBe(19)
    })

    test("a count that cannot be stored is aggregated once across processes: the others retry later instead of counting", async () => {
      state.failPut = true
      const answers = await askTwentyProcesses(50)
      expect(state.countSyncingWorkspaces).toHaveBeenCalledTimes(1)
      expect(pendingErrors(answers)).toBe(19)
    })

    test("with Redis down nobody aggregates: a process answers from the count it last saw, else asks to retry later", async () => {
      const planningModule = await freshPlanning()
      state.discovered = ["w000"]
      const getAccountCadence = () =>
        planningModule.getCurrentCadence({
          workspaceId: "w000",
          network: "google",
          credentialId: "cred-a",
          advertisingAccountId: "w000-acc-00",
        })
      // A process that already read a count keeps using it.
      const lastSeenCadence = await getAccountCadence()
      state.countSyncingWorkspaces.mockClear()
      state.down = true
      const answers = await Promise.all(
        Array.from({ length: 20 }, getAccountCadence),
      )
      expect(answers.every((cadence) => cadence === lastSeenCadence)).toBe(true)
      // A process that never saw one asks to retry.
      const coldPlanningModule = await freshPlanning()
      await expect(
        coldPlanningModule.getCurrentCadence({
          workspaceId: "w000",
          network: "google",
          credentialId: "cred-a",
          advertisingAccountId: "w000-acc-00",
        }),
      ).rejects.toMatchObject({ name: "ConsumerCountPendingError" })
      expect(state.countSyncingWorkspaces).not.toHaveBeenCalled()
    })
  })

  test("workspaces split only the credential they share: a workspace on its own credential is not slowed by a crowded platform credential", async () => {
    state.discovered = ["w000", "w001"]
    state.byCredential = [
      { credentialId: "cred-a", count: 100 },
      { credentialId: "cred-own", count: 1 },
    ]
    await planning.refreshConsumerCounts(["google"])
    const accounts = await planning.listEligibleAccounts("w000")
    const crowded = await planning.planNetworkCadences({
      workspaceId: "w000",
      network: "google",
      credentialId: "cred-a",
      accounts,
    })
    const alone = await planning.planNetworkCadences({
      workspaceId: "w001",
      network: "google",
      credentialId: "cred-own",
      accounts: await planning.listEligibleAccounts("w001"),
    })
    expect(plannedOperations(alone.values())).toBeGreaterThan(
      plannedOperations(crowded.values()),
    )
    expect(state.countSyncingWorkspaces).not.toHaveBeenCalled()
  })
})
