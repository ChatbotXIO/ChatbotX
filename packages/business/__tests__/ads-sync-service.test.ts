import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  enabled: true,
  networks: ["meta"] as string[],
  accounts: [] as unknown[],
  pass: null as unknown,
  cancel: null as unknown,
  add: vi.fn(),
  remove: vi.fn(),
  getJob: vi.fn(),
  refreshConsumerCounts: vi.fn(),
  warn: vi.fn(),
  due: [] as unknown[],
  states: [] as unknown[],
  /** The rows of the account's daily insights pass (`kind: "insightsDaily"`). */
  insightStates: [] as unknown[],
  waiting: new Set<string>(),
  discoveries: [] as unknown[],
  hasMore: false,
  requestRediscovery: vi.fn(),
  changeFeedEnabled: true,
  duePolls: [] as unknown[],
  queueDuePolls: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { warn: state.warn, error: vi.fn(), info: vi.fn() },
}))
vi.mock("../src/ads-sync/enabled-networks", () => ({
  listNetworksConfiguredAnywhere: () =>
    Promise.resolve(state.enabled ? state.networks : []),
  resolveCredentialIds: () =>
    Promise.resolve(
      new Map(
        ["meta", "google", "tiktok"].map((network) => [
          network,
          state.networks.includes(network) ? `cred-${network}` : null,
        ]),
      ),
    ),
  isNetworkSyncEnabledForWorkspace: (_workspaceId: string, network: string) =>
    Promise.resolve(state.enabled && state.networks.includes(network)),
}))
vi.mock("../src/ads-sync/keys", () => ({
  isAdsSyncEnabled: () => state.enabled,
  isAdsChangeFeedEnabled: () => state.changeFeedEnabled,
}))
vi.mock("../src/ads-sync/change-feed/change-poll", () => ({
  runChangePoll: vi.fn(),
}))
vi.mock("../src/ads-sync/discovery", () => ({ discoverWorkspace: vi.fn() }))
vi.mock("../src/ads-sync/inventory-run", () => ({ runInventory: vi.fn() }))
vi.mock("../src/ads-sync/insights/run", () => ({ runInsights: vi.fn() }))
vi.mock("../src/ads-sync/planning", () => ({
  refreshConsumerCounts: state.refreshConsumerCounts,
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  adsSyncQueue: { add: state.add, remove: state.remove, getJob: state.getJob },
  adsSyncInventoryJobId: (account: string, token: string) =>
    `ads-sync-inv-${account}-${token}`,
  buildAdsSyncInventoryJob: (data: {
    advertisingAccountId: string
    queueToken: string
  }) => ({
    name: "inventory",
    data: { type: "inventory", data },
    opts: {
      jobId: `ads-sync-inv-${data.advertisingAccountId}-${data.queueToken}`,
    },
  }),
  buildAdsSyncInsightsJob: (data: {
    advertisingAccountId: string
    kind: string
    queueToken: string
  }) => ({
    name: "insights",
    data: { type: "insights", data },
    opts: {
      jobId: `ads-sync-ins-${data.kind}-${data.advertisingAccountId}-${data.queueToken}`,
    },
  }),
  buildAdsSyncDiscoverJob: vi.fn(),
  buildAdsSyncChangesJob: (data: {
    advertisingAccountId: string
    queueToken: string
  }) => ({
    name: "changes",
    data: { type: "changes", data },
    opts: {
      jobId: `ads-sync-chg-${data.advertisingAccountId}-${data.queueToken}`,
    },
  }),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  advertisingInsightRepository: { clipCoverage: vi.fn() },
  advertisingChangeFeedRepository: {
    queueDue: (input: unknown) => {
      state.queueDuePolls(input)
      return Promise.resolve(state.duePolls)
    },
  },
  advertisingDiscoveryRepository: {
    queueDue: () => Promise.resolve([]),
    listForWorkspace: () => Promise.resolve(state.discoveries),
    requestRediscovery: state.requestRediscovery,
  },
  advertisingInventoryRepository: {
    listAccounts: () => Promise.resolve(state.accounts),
    listAccountsForHealth: () =>
      Promise.resolve(
        (state.accounts as object[]).map((account) => ({
          ...account,
          hasMoreInNetwork: state.hasMore,
        })),
      ),
    findAccount: () => Promise.resolve(state.accounts[0]),
    listAccountsForHealthPage: (input: {
      afterId: string | null
      limit: number
    }) =>
      Promise.resolve(
        (state.accounts as { id: string }[])
          .filter(
            (row) => input.afterId === null || row.id > (input.afterId ?? ""),
          )
          .slice(0, input.limit + 1),
      ),
  },
  advertisingSyncRepository: {
    queueDue: () => Promise.resolve(state.due),
    listStates: (input: { kind?: string }) =>
      Promise.resolve(
        input.kind === "insightsDaily" ? state.insightStates : state.states,
      ),
    listAccountIdsWithOpenJobs: () => Promise.resolve(state.waiting),
    requestPass: () => Promise.resolve(state.pass),
    cancelJob: () => Promise.resolve(state.cancel),
    findJob: () =>
      Promise.resolve({
        id: "job-1",
        status: "queued",
        advertisingAccountId: "acc-1",
        createdAt: new Date("2026-12-25T10:00:00Z"),
        startedAt: null,
        finishedAt: null,
        errorCategory: null,
        objectCount: null,
      }),
  },
}))

const { adsSyncService } = await import("../src/ads-sync/service")
const { getSyncHealthState } = await import("../src/ads-sync/health")
const { forgetHealthSnapshots } = await import(
  "../src/ads-sync/health-snapshot"
)
const { getNextSyncAfterFailure } = await import("../src/ads-sync/next-run")

const NOW = new Date("2026-12-25T10:00:00Z")
const account = {
  id: "acc-1",
  network: "meta",
  accountKey: "act_1",
  lifecycle: "active",
}
const request = {
  workspaceId: "w1",
  network: "meta",
  adAccountId: "act_1",
  requestedBy: "t1",
  now: NOW,
} as const

beforeEach(() => {
  state.enabled = true
  state.networks = ["meta"]
  state.accounts = [account]
  state.pass = { kind: "queued", queueToken: "tok-1", jobId: "job-1" }
  state.cancel = { kind: "cancelled", removedToken: null }
  state.add.mockReset()
  state.remove.mockReset()
  state.getJob.mockReset().mockResolvedValue(undefined)
  state.refreshConsumerCounts.mockReset()
  state.warn.mockReset()
  state.due = []
  state.states = []
  state.insightStates = []
  state.waiting = new Set()
  state.discoveries = []
  state.hasMore = false
  state.changeFeedEnabled = true
  state.duePolls = []
  state.queueDuePolls.mockReset()
  forgetHealthSnapshots("w1")
  state.requestRediscovery.mockReset().mockResolvedValue({ kind: "queued" })
})

describe("ads.syncAdAccount", () => {
  test("a queued pass is added under a job id made of its token (no colon), so a scan of the same pass is the same job", async () => {
    const job = await adsSyncService.requestSync(request)
    expect(job).toMatchObject({ id: "job-1", adAccountId: "act_1" })
    const [, , options] = state.add.mock.calls[0] ?? []
    expect(options.jobId).toBe("ads-sync-inv-acc-1-tok-1")
    expect(options.jobId).not.toContain(":")
  })

  test("joining a pass already queued adds the same job id again, never a second pass", async () => {
    state.pass = { kind: "joined", queueToken: "tok-1", jobId: "job-2" }
    await adsSyncService.requestSync(request)
    await adsSyncService.requestSync(request)
    const ids = state.add.mock.calls.map(([, , options]) => options.jobId)
    expect(new Set(ids).size).toBe(1)
  })

  test("a running pass is a distinct answer with a real retry, not a cooldown", async () => {
    state.pass = { kind: "running" }
    await expect(adsSyncService.requestSync(request)).rejects.toMatchObject({
      code: "adsSyncInProgress",
      data: { retryAfterSeconds: 60 },
    })
  })

  test("inside the cooldown is refused with the real wait", async () => {
    state.pass = { kind: "cooldown", retryAfterSeconds: 240 }
    await expect(adsSyncService.requestSync(request)).rejects.toMatchObject({
      code: "adsSyncCooldown",
      data: { retryAfterSeconds: 240 },
    })
  })

  test("is refused while sync is off, for a network that is not switched on, for an unknown account and for one that does not sync", async () => {
    state.enabled = false
    await expect(adsSyncService.requestSync(request)).rejects.toMatchObject({
      code: "adsSyncDisabled",
    })
    state.enabled = true
    await expect(
      adsSyncService.requestSync({ ...request, network: "google" }),
    ).rejects.toMatchObject({ code: "adsSyncDisabled" })
    await expect(
      adsSyncService.requestSync({ ...request, adAccountId: "act_2" }),
    ).rejects.toMatchObject({ code: "adAccountNotSynced" })
    state.pass = { kind: "notSyncable" }
    await expect(adsSyncService.requestSync(request)).rejects.toMatchObject({
      code: "adAccountNotSyncable",
    })
  })
})

describe("queue job of a queued pass", () => {
  const queueJobInState = (jobState: string) => ({
    getState: () => Promise.resolve(jobState),
    retry: vi.fn(),
  })
  const expiredQueuedPass = {
    id: "s1",
    workspaceId: "w1",
    advertisingAccountId: "acc-1",
    kind: "inventory",
    queueToken: "tok-1",
  }

  test("a due insights pass gets an insights queue job of its own kind, never an inventory one", async () => {
    state.getJob.mockResolvedValue(undefined)
    state.due = [{ ...expiredQueuedPass, kind: "insightsHourly" }]
    await expect(adsSyncService.scan(NOW)).resolves.toMatchObject({
      inventories: 0,
      insights: 1,
    })
    expect(state.add).toHaveBeenCalledWith("insights", expect.anything(), {
      jobId: "ads-sync-ins-insightsHourly-acc-1-tok-1",
    })
  })

  test("a pass whose job failed every attempt before it could claim (database down) runs again once the scanner re-queues it: the kept job is retried with its attempts reset, not re-added under its taken id", async () => {
    const failedQueueJob = queueJobInState("failed")
    state.getJob.mockResolvedValue(failedQueueJob)
    state.due = [expiredQueuedPass]
    await adsSyncService.scan(NOW)
    expect(state.getJob).toHaveBeenCalledWith("ads-sync-inv-acc-1-tok-1")
    expect(failedQueueJob.retry).toHaveBeenCalledWith("failed", {
      resetAttemptsMade: true,
      resetAttemptsStarted: true,
    })
    expect(state.add).not.toHaveBeenCalled()
  })

  test("a job still waiting or running is left alone, and a vanished one is added", async () => {
    const waiting = queueJobInState("waiting")
    state.getJob.mockResolvedValue(waiting)
    state.due = [expiredQueuedPass]
    await adsSyncService.scan(NOW)
    expect(waiting.retry).not.toHaveBeenCalled()
    expect(state.add).not.toHaveBeenCalled()
    state.getJob.mockResolvedValue(undefined)
    await adsSyncService.scan(NOW)
    expect(state.add).toHaveBeenCalledWith("inventory", expect.anything(), {
      jobId: "ads-sync-inv-acc-1-tok-1",
    })
  })

  test("two recoveries of one failed job: the one that loses the retry reads again, finds the job live and is done", async () => {
    const failed = queueJobInState("failed")
    failed.retry.mockRejectedValue(
      new Error("Job ads-sync-inv-acc-1-tok-1 is not in the failed state"),
    )
    state.getJob
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(queueJobInState("waiting"))
    state.due = [expiredQueuedPass]
    await adsSyncService.scan(NOW)
    expect(state.getJob).toHaveBeenCalledTimes(2)
    expect(state.add).not.toHaveBeenCalled()
    expect(state.warn).not.toHaveBeenCalled()
  })

  test("a job removed between the read and the retry is added on the next read", async () => {
    const failed = queueJobInState("failed")
    failed.retry.mockRejectedValue(new Error("Missing key for job"))
    state.getJob.mockResolvedValueOnce(failed).mockResolvedValueOnce(undefined)
    state.due = [expiredQueuedPass]
    await adsSyncService.scan(NOW)
    expect(state.add).toHaveBeenCalledTimes(1)
  })

  test("a job removed after it was found but before its state was read (unknown) is added", async () => {
    state.getJob.mockResolvedValue(queueJobInState("unknown"))
    state.due = [expiredQueuedPass]
    await adsSyncService.scan(NOW)
    expect(state.add).toHaveBeenCalledTimes(1)
  })

  test("one account whose queue job cannot be added never stops the batch: it is logged with its ids and the rest are queued", async () => {
    const other = {
      ...expiredQueuedPass,
      id: "s2",
      advertisingAccountId: "acc-2",
    }
    state.getJob.mockImplementation((id: string) =>
      id.includes("acc-1")
        ? Promise.reject(new Error("Connection is closed"))
        : Promise.resolve(undefined),
    )
    state.due = [expiredQueuedPass, other]
    await expect(adsSyncService.scan(NOW)).resolves.toEqual({
      discoveries: 0,
      inventories: 2,
      insights: 0,
      changePolls: 0,
    })
    expect(state.add).toHaveBeenCalledWith("inventory", expect.anything(), {
      jobId: "ads-sync-inv-acc-2-tok-1",
    })
    expect(state.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "w1",
        advertisingAccountId: "acc-1",
      }),
      expect.any(String),
    )
  })

  test("a retry that keeps failing on an unchanged job gives up after a bounded number of reads, and a Sync now still returns its job", async () => {
    const failed = queueJobInState("failed")
    failed.retry.mockRejectedValue(new Error("boom"))
    state.getJob.mockResolvedValue(failed)
    state.pass = { kind: "joined", queueToken: "tok-1", jobId: "job-2" }
    await expect(adsSyncService.requestSync(request)).resolves.toMatchObject({
      id: "job-1",
    })
    expect(failed.retry).toHaveBeenCalledTimes(3)
    expect(state.warn).toHaveBeenCalledTimes(1)
  })

  test("the scanner refreshes the consumer counts once per run for the networks switched on", async () => {
    await adsSyncService.scan(NOW)
    expect(state.refreshConsumerCounts).toHaveBeenCalledTimes(1)
    expect(state.refreshConsumerCounts).toHaveBeenCalledWith(["meta"])
  })

  describe("change polls of the Google accelerator", () => {
    const duePoll = {
      id: "feed-1",
      workspaceId: "w1",
      advertisingAccountId: "acc-9",
      queueToken: "tok-9",
    }

    test("a Google network switched on: due polls are queued under a job id made of their token", async () => {
      state.networks = ["meta", "google"]
      state.duePolls = [duePoll]
      await expect(adsSyncService.scan(NOW)).resolves.toMatchObject({
        changePolls: 1,
      })
      expect(state.add).toHaveBeenCalledWith("changes", expect.anything(), {
        jobId: "ads-sync-chg-acc-9-tok-9",
      })
    })

    test("no Google network configured anywhere: the feed is not even asked", async () => {
      state.duePolls = [duePoll]
      await adsSyncService.scan(NOW)
      expect(state.queueDuePolls).not.toHaveBeenCalled()
    })

    test("the emergency switch off: the feed is not asked, the scheduled passes still queue", async () => {
      state.networks = ["meta", "google"]
      state.changeFeedEnabled = false
      state.duePolls = [duePoll]
      await expect(adsSyncService.scan(NOW)).resolves.toMatchObject({
        changePolls: 0,
      })
      expect(state.queueDuePolls).not.toHaveBeenCalled()
    })

    test("a poll whose queue job cannot be added stays queued in the database (the next scan after its expiry adds it again) and does not stop the others", async () => {
      state.networks = ["google"]
      state.duePolls = [duePoll, { ...duePoll, advertisingAccountId: "acc-10" }]
      state.getJob.mockImplementation((id: string) =>
        id.includes("acc-9")
          ? Promise.reject(new Error("Connection is closed"))
          : Promise.resolve(undefined),
      )
      await adsSyncService.scan(NOW)
      expect(state.add).toHaveBeenCalledWith("changes", expect.anything(), {
        jobId: "ads-sync-chg-acc-10-tok-9",
      })
      expect(state.warn).toHaveBeenCalled()
    })
  })

  test("joining a pass whose job is kept failed revives it too", async () => {
    const failed = queueJobInState("failed")
    state.getJob.mockResolvedValue(failed)
    state.pass = { kind: "joined", queueToken: "tok-1", jobId: "job-2" }
    await adsSyncService.requestSync(request)
    expect(failed.retry).toHaveBeenCalled()
  })
})

/** A fresh read: the snapshot shared for a few seconds is dropped first, so each read sees the state the test set. */
const readHealth = () => {
  forgetHealthSnapshots("w1")
  return adsSyncService.getSyncHealth("w1", NOW)
}

describe("ads.listSyncHealthAccounts", () => {
  test("pages through a network's accounts with the same health as the summary, and a cursor until the last page", async () => {
    state.accounts = ["acc-1", "acc-2", "acc-3"].map((id, index) => ({
      ...account,
      id,
      accountKey: `act_${index + 1}`,
      name: null,
      status: "active",
    }))
    state.states = [
      {
        advertisingAccountId: "acc-3",
        status: "idle",
        cadenceMinutes: 60,
        lastSuccessAt: new Date(NOW.getTime() - 10 * 60_000),
        nextSyncAt: new Date(NOW.getTime() + 50 * 60_000),
        lastRequestedAt: null,
        lastErrorCategory: null,
        lastObjectCount: 12,
        lastAttemptAt: null,
        lastHeartbeatAt: null,
        waitReason: null,
      },
    ]
    const first = await adsSyncService.listSyncHealthAccounts(
      { workspaceId: "w1", network: "meta", limit: 2 },
      NOW,
    )
    expect(first.accounts.map((row) => row.adAccountId)).toEqual([
      "act_1",
      "act_2",
    ])
    expect(first.nextCursor).toBe("acc-2")
    const last = await adsSyncService.listSyncHealthAccounts(
      {
        workspaceId: "w1",
        network: "meta",
        limit: 2,
        cursor: first.nextCursor ?? undefined,
      },
      NOW,
    )
    expect(last.nextCursor).toBeNull()
    const summary = await readHealth()
    expect(last.accounts).toEqual(
      summary.accounts.filter((row) => row.adAccountId === "act_3"),
    )
    expect(last.accounts[0]).toMatchObject({
      health: "ok",
      lastObjectCount: 12,
    })
  })
})

describe("ads.getSyncHealth", () => {
  test("simultaneous polls of one workspace share one read of its rows, and a large network says it was cut", async () => {
    let reads = 0
    forgetHealthSnapshots("w1")
    const listStates = vi.fn(() => {
      reads += 1
      return Promise.resolve([])
    })
    const repositories = await import("@chatbotx.io/database/repositories")
    const original = repositories.advertisingSyncRepository.listStates
    repositories.advertisingSyncRepository.listStates = listStates as never
    state.hasMore = true
    const [first, second] = await Promise.all([
      adsSyncService.getSyncHealth("w1", NOW),
      adsSyncService.getSyncHealth("w1", NOW),
    ])
    repositories.advertisingSyncRepository.listStates = original
    // One read of each kind of pass (the listing and the daily numbers) for both polls.
    expect(reads).toBe(2)
    expect(first).toEqual(second)
    expect(
      first.networkStatuses.find((entry) => entry.network === "meta")
        ?.accountsTruncated,
    ).toBe(true)
  })

  const healthState = (over: object) => ({
    advertisingAccountId: "acc-1",
    status: "idle",
    cadenceMinutes: 60,
    lastHeartbeatAt: null,
    lastSuccessAt: null,
    nextSyncAt: null,
    lastErrorCategory: null,
    lastObjectCount: null,
    lastRequestedAt: null,
    lastAttemptAt: null,
    waitReason: null,
    ...over,
  })

  test("the account's stored daily numbers have their own health, beside the listing's", async () => {
    state.states = [
      healthState({ lastSuccessAt: new Date(NOW.getTime() - 60_000) }),
    ]
    state.insightStates = [
      healthState({
        cadenceMinutes: 30,
        lastSuccessAt: new Date(NOW.getTime() - 3 * 60 * 60_000),
        nextSyncAt: new Date(NOW.getTime() - 2 * 60 * 60_000),
        lastErrorCategory: "transient",
      }),
    ]
    const [account] = (await readHealth()).accounts
    expect(account?.health).toBe("ok")
    expect(account?.insights).toMatchObject({
      health: "delayed",
      cadenceMinutes: 30,
      lastErrorCategory: "transient",
      lastSyncedAt: new Date(NOW.getTime() - 3 * 60 * 60_000).toISOString(),
    })
  })

  test("an account with no daily numbers schedule yet has no insights health", async () => {
    state.states = [healthState({})]
    expect((await readHealth()).accounts[0]?.insights).toBeNull()
  })

  test("a pass the budget postponed leaves the row idle, but its waiting jobs keep the account pending so the caller keeps polling", async () => {
    state.states = [healthState({ lastErrorCategory: "throttled" })]
    state.waiting = new Set(["acc-1"])
    const health = await readHealth()
    expect(health.accounts[0]).toMatchObject({
      pending: true,
      passStatus: "postponed",
      // An older row without a stored reason reads as the network's throttle.
      waitReason: "providerThrottled",
    })
    state.waiting = new Set()
    const settled = await readHealth()
    expect(settled.accounts[0]?.pending).toBe(false)
  })

  test("says why an account waits: the planner had no budget for it, or whose gate postponed its pass", async () => {
    state.states = [healthState({ cadenceMinutes: null })]
    expect((await readHealth()).accounts[0]).toMatchObject({
      health: "waiting",
      waitReason: "budget",
    })
    state.states = [
      healthState({
        lastErrorCategory: "throttled",
        waitReason: "storeUnavailable",
      }),
    ]
    expect((await readHealth()).accounts[0]?.waitReason).toBe(
      "storeUnavailable",
    )
  })

  test("the cooldown is served from the last manual request, and ends", async () => {
    state.states = [
      healthState({ lastRequestedAt: new Date(NOW.getTime() - 60_000) }),
    ]
    expect((await readHealth()).accounts[0]?.nextAllowedSyncAt).toBe(
      "2026-12-25T10:04:00.000Z",
    )
    state.states = [
      healthState({ lastRequestedAt: new Date(NOW.getTime() - 6 * 60_000) }),
    ]
    expect((await readHealth()).accounts[0]?.nextAllowedSyncAt).toBeNull()
  })

  test("every network says whether it syncs and why not, and how its account listing went", async () => {
    state.discoveries = [
      {
        network: "meta",
        status: "idle",
        nextDiscoveryAt: new Date("2026-12-25T11:00:00Z"),
        lastAttemptAt: new Date("2026-12-25T09:59:00Z"),
        lastCompletedAt: null,
        lastErrorCategory: "reconnectRequired",
        lastRequestedAt: new Date("2026-12-25T09:58:00Z"),
      },
    ]
    const health = await readHealth()
    expect(health.networkStatuses).toEqual([
      {
        network: "meta",
        syncStatus: "on",
        discovery: {
          status: "failed",
          lastAttemptAt: "2026-12-25T09:59:00.000Z",
          lastCompletedAt: null,
          lastErrorCategory: "reconnectRequired",
          waitReason: null,
          nextAttemptAt: "2026-12-25T11:00:00.000Z",
        },
        accountsTruncated: false,
      },
      {
        network: "google",
        syncStatus: "noCredential",
        discovery: expect.objectContaining({ status: "notStarted" }),
        accountsTruncated: false,
      },
      {
        network: "tiktok",
        syncStatus: "noCredential",
        discovery: expect.objectContaining({ status: "notStarted" }),
        accountsTruncated: false,
      },
    ])
    expect(health.nextAllowedRediscoveryAt).toBe("2026-12-25T10:03:00.000Z")
    state.enabled = false
    const switchedOff = await readHealth()
    expect(switchedOff.enabled).toBe(false)
    expect(
      switchedOff.networkStatuses.map((entry) => entry.syncStatus),
    ).toEqual(["switchedOff", "switchedOff", "switchedOff"])
  })

  test("the object count comes from the state row (no count query per poll)", async () => {
    state.states = [healthState({ lastObjectCount: 561 })]
    const health = await readHealth()
    expect(health.accounts[0]?.lastObjectCount).toBe(561)
  })
})

describe("ads.rediscoverAdAccounts", () => {
  test("a person's request is queued with its cooldown, a repeat inside it is refused with the real wait", async () => {
    const accepted = await adsSyncService.requestRediscovery({
      workspaceId: "w1",
      cooldownMs: 5 * 60_000,
      now: NOW,
    })
    expect(accepted).toEqual({
      status: "queued",
      nextAllowedRediscoveryAt: "2026-12-25T10:05:00.000Z",
    })
    state.requestRediscovery.mockResolvedValue({
      kind: "cooldown",
      retryAfterSeconds: 120,
    })
    await expect(
      adsSyncService.requestRediscovery({
        workspaceId: "w1",
        cooldownMs: 5 * 60_000,
      }),
    ).rejects.toMatchObject({
      code: "adsRediscoveryCooldown",
      data: { retryAfterSeconds: 120 },
    })
  })

  test("a workspace without an ads connection, or with the sync switched off, is refused", async () => {
    state.requestRediscovery.mockResolvedValue({ kind: "noConnection" })
    await expect(
      adsSyncService.requestRediscovery({
        workspaceId: "w1",
        cooldownMs: null,
      }),
    ).rejects.toMatchObject({ code: "adsNoConnection" })
    state.enabled = false
    await expect(
      adsSyncService.requestRediscovery({
        workspaceId: "w1",
        cooldownMs: null,
      }),
    ).rejects.toMatchObject({ code: "adsSyncDisabled" })
  })
})

describe("ads.cancelSyncJob", () => {
  test("a pass only this job asked for is taken back and its queue job removed", async () => {
    state.cancel = { kind: "cancelled", removedToken: "tok-1" }
    await adsSyncService.cancelJob({ workspaceId: "w1", jobId: "job-1" })
    expect(state.remove).toHaveBeenCalledWith("ads-sync-inv-acc-1-tok-1")
  })

  test("a pass other jobs also wait for stays in the queue", async () => {
    await adsSyncService.cancelJob({ workspaceId: "w1", jobId: "job-1" })
    expect(state.remove).not.toHaveBeenCalled()
  })

  test("a finished or unknown job is refused", async () => {
    state.cancel = { kind: "finished" }
    await expect(
      adsSyncService.cancelJob({ workspaceId: "w1", jobId: "job-1" }),
    ).rejects.toMatchObject({ code: "adsSyncJobFinished" })
    state.cancel = { kind: "notFound" }
    await expect(
      adsSyncService.cancelJob({ workspaceId: "w1", jobId: "job-1" }),
    ).rejects.toMatchObject({ code: "notFound" })
  })
})

describe("sync health", () => {
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
  const row = (over: object) => ({
    status: "idle" as const,
    cadenceMinutes: 60,
    nextSyncAt: null,
    lastRequestedAt: null,
    lastAttemptAt: null,
    lastHeartbeatAt: null,
    lastSuccessAt: ago(10),
    lastErrorCategory: null,
    ...over,
  })

  test("reads the state of the row", () => {
    expect(getSyncHealthState({ state: null, now: NOW })).toBe("notSynced")
    expect(getSyncHealthState({ state: row({}), now: NOW })).toBe("ok")
    expect(
      getSyncHealthState({ state: row({ lastSuccessAt: ago(150) }), now: NOW }),
    ).toBe("delayed")
    expect(
      getSyncHealthState({
        state: row({ lastErrorCategory: "reconnectRequired" }),
        now: NOW,
      }),
    ).toBe("failing")
    expect(
      getSyncHealthState({
        state: row({ lastErrorCategory: "throttled" }),
        now: NOW,
      }),
    ).toBe("ok")
    expect(
      getSyncHealthState({
        state: row({ lastErrorCategory: "tooLarge" }),
        now: NOW,
      }),
    ).toBe("incomplete")
    expect(
      getSyncHealthState({ state: row({ cadenceMinutes: null }), now: NOW }),
    ).toBe("waiting")
  })

  test("a run is syncing only while its worker heartbeats: a stopped worker reads delayed", () => {
    expect(
      getSyncHealthState({
        state: row({ status: "running", lastHeartbeatAt: ago(2) }),
        now: NOW,
      }),
    ).toBe("syncing")
    expect(
      getSyncHealthState({
        state: row({ status: "running", lastHeartbeatAt: ago(40) }),
        now: NOW,
      }),
    ).toBe("delayed")
    expect(
      getSyncHealthState({ state: row({ status: "running" }), now: NOW }),
    ).toBe("delayed")
    // Within 10 minutes of silence: a stopped worker shows before the 15-minute takeover.
    expect(
      getSyncHealthState({
        state: row({ status: "running", lastHeartbeatAt: ago(11) }),
        now: NOW,
      }),
    ).toBe("delayed")
  })

  test("an overdue pass reads delayed even after a failed or cut previous pass", () => {
    for (const lastErrorCategory of ["transient", "tooLarge"]) {
      expect(
        getSyncHealthState({
          state: row({
            status: "queued",
            nextSyncAt: ago(11),
            lastErrorCategory,
          }),
          now: NOW,
        }),
      ).toBe("delayed")
    }
  })

  test("a pass due or asked for more than 10 minutes ago that has not started reads delayed (the worker is stopped)", () => {
    expect(
      getSyncHealthState({
        state: row({ status: "queued", nextSyncAt: ago(11) }),
        now: NOW,
      }),
    ).toBe("delayed")
    expect(
      getSyncHealthState({
        state: row({ status: "queued", nextSyncAt: ago(5) }),
        now: NOW,
      }),
    ).toBe("ok")
    expect(
      getSyncHealthState({
        state: row({
          status: "queued",
          nextSyncAt: new Date(NOW.getTime() + 60 * 60_000),
          lastRequestedAt: ago(12),
          lastAttemptAt: ago(30),
        }),
        now: NOW,
      }),
    ).toBe("delayed")
    // A never-synced account stuck in the queue is delayed, not "not synced yet".
    expect(
      getSyncHealthState({
        state: row({
          status: "queued",
          nextSyncAt: ago(20),
          lastSuccessAt: null,
        }),
        now: NOW,
      }),
    ).toBe("delayed")
  })

  test("a failed run is tried again by kind: a closed gate at its own time, a temporary error with backoff, a permanent one after the next discovery", () => {
    const at = (failure: object, attempts: number) =>
      (getNextSyncAfterFailure({
        failure: failure as never,
        attempts,
        now: NOW,
      }).getTime() -
        NOW.getTime()) /
      60_000
    expect(at({ category: "throttled", retryAfterSeconds: 120 }, 0)).toBe(2)
    expect(at({ category: "transient" }, 0)).toBe(5)
    expect(at({ category: "transient" }, 9)).toBe(180)
    expect(at({ category: "reconnectRequired" }, 0)).toBe(360)
    expect(at({ category: "invalidRequest" }, 0)).toBe(360)
  })
})
