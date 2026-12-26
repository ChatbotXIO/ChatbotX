import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  admit: vi.fn(),
  outcome: null as unknown,
  resolved: null as unknown,
  attemptsSeen: [] as unknown[],
  lists: {
    campaigns: [] as unknown[],
    adSets: [] as unknown[],
    ads: [] as unknown[],
  },
}))

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("../src/ads-sync/admission", () => ({ admitBulkRead: state.admit }))
vi.mock("../src/ads-analytics/reporting-sources", () => ({
  createReportRequestScope: () => ({
    unavailable: new Map(),
    contexts: new Map(),
  }),
  loadChannelSources: () =>
    Promise.resolve([
      {
        ref: {
          kind: "channel",
          id: "conn-1",
          workspaceId: "w1",
          channel: "messenger",
          integrationId: "i1",
        },
      },
    ]),
  resolveReportingSources: (
    _workspace: string,
    options: { attempts?: { onAttempt?: () => Promise<void> } },
  ) => (state.resolved as (o: unknown) => Promise<unknown>)(options),
}))
vi.mock("../src/ads-analytics/ad-performance-report-reads", () => ({
  readThroughCandidates: (
    scope: { candidates: unknown[] },
    spec: {
      read: (token: string, gate: () => Promise<boolean>) => Promise<unknown>
    },
  ) => {
    state.attemptsSeen.push(scope.candidates)
    return (state.outcome as (s: typeof spec) => Promise<unknown>)(spec)
  },
}))
vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => {
  const mockEdgeList =
    (rows: () => unknown[]) =>
    async (input: { attempts: { onAttempt: () => Promise<void> } }) => {
      await input.attempts.onAttempt()
      return { data: rows(), truncated: false }
    }
  return {
    ...(await importOriginal<object>()),
    listAccountCampaigns: mockEdgeList(() => state.lists.campaigns),
    listAccountAdSets: mockEdgeList(() => state.lists.adSets),
    listAccountAds: mockEdgeList(() => state.lists.ads),
  }
})

const { metaInventoryAdapter } = await import("../src/ads-sync/adapters/meta")

const inventoryReadInput = {
  workspaceId: "w1",
  credentialId: "cred-own",
  accountKey: "act_1",
  currency: "USD",
  timezone: "UTC",
  jobClass: "inventory",
  heartbeat: () => Promise.resolve(),
  access: [
    {
      authorizationKind: "facebookAdsWorkspace",
      authorizationId: "ws-source",
      loginCustomerId: null,
    },
    {
      authorizationKind: "messagingAdsConnection",
      authorizationId: "conn-1",
      loginCustomerId: null,
    },
  ],
} as const

/** A reader that runs the spec's read for real with a token, like the candidate loop does. */
const runCandidateRead = (spec: {
  read: (t: string, g: () => Promise<boolean>) => Promise<unknown>
}) =>
  spec
    .read("token", () => Promise.resolve(false))
    .then((value) => ({ status: "ok", value }))

beforeEach(() => {
  state.admit.mockReset().mockResolvedValue({ admitted: true })
  state.outcome = runCandidateRead
  state.attemptsSeen = []
  state.lists = { campaigns: [], adSets: [], ads: [] }
})

describe("Meta inventory adapter", () => {
  test("every physical attempt is admitted first (one per edge here), and no account list is read", async () => {
    state.lists.campaigns = [
      {
        id: "c1",
        name: "C",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ACTIVE",
        issues: [],
        budget: null,
      },
    ]
    const result = await metaInventoryAdapter.readInventory(inventoryReadInput)
    expect(result).toMatchObject({
      outcome: "complete",
      campaigns: [{ key: "c1", status: "active" }],
    })
    expect(state.admit).toHaveBeenCalledTimes(3)
    expect(state.admit.mock.calls[0]?.[0]).toMatchObject({
      target: { network: "meta", adAccountId: "act_1" },
    })
    // The read goes through the stored access paths, not through a resolved account list.
    expect(state.attemptsSeen[0]).toEqual([
      { kind: "workspace", id: "ws-source", workspaceId: "w1" },
      {
        kind: "channel",
        id: "conn-1",
        workspaceId: "w1",
        channel: "messenger",
        integrationId: "i1",
      },
    ])
  })

  test("the budget closing in the middle of a read fails it as later and keeps nothing", async () => {
    state.admit.mockResolvedValueOnce({ admitted: true }).mockResolvedValue({
      admitted: false,
      reason: "budget",
      retryAfterSeconds: 77,
    })
    state.lists.campaigns = [
      {
        id: "c1",
        name: "C",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ACTIVE",
        issues: [],
        budget: null,
      },
    ]
    const result = await metaInventoryAdapter.readInventory(inventoryReadInput)
    expect(result).toEqual({
      outcome: "failed",
      failure: {
        category: "throttled",
        retryAfterSeconds: 77,
        waitReason: "budget",
      },
    })
    // The budget is the workspace's effective Meta app credential, not one constant key for every app.
    expect(state.admit).toHaveBeenCalledWith(
      expect.objectContaining({
        target: expect.objectContaining({ credentialId: "cred-own" }),
      }),
    )
  })

  test("an archived ad stays archived (Meta's word), never deleted", async () => {
    state.lists.campaigns = [
      {
        id: "c1",
        name: "C",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ACTIVE",
        issues: [],
        budget: null,
      },
    ]
    state.lists.adSets = [
      {
        id: "s1",
        name: "S",
        campaignId: "c1",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ACTIVE",
        issues: [],
        budget: null,
        startTime: "1766664000",
        endTime: null,
      },
    ]
    state.lists.ads = [
      {
        id: "a1",
        name: "A",
        status: "ARCHIVED",
        effective_status: "ARCHIVED",
        campaign: { id: "c1" },
        adset: { id: "s1" },
        issues_info: [],
        ad_review_feedback: [],
      },
    ]
    const result = await metaInventoryAdapter.readInventory(inventoryReadInput)
    expect(result).toMatchObject({
      ads: [{ key: "a1", status: "archived" }],
      adSets: [{ startAt: new Date(1_766_664_000_000) }],
    })
  })

  test("keeps the spend cap and bid fields in major units of the account currency, and unknown stays null", async () => {
    state.lists.campaigns = [
      {
        id: "c1",
        name: "C",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ACTIVE",
        issues: [],
        budget: null,
        spendCapMinor: 250_000,
        bidStrategy: "COST_CAP",
      },
      {
        id: "c2",
        name: "C2",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ACTIVE",
        issues: [],
        budget: null,
        spendCapMinor: null,
        bidStrategy: null,
      },
    ]
    state.lists.adSets = [
      {
        id: "s1",
        name: "S",
        campaignId: "c1",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ACTIVE",
        issues: [],
        budget: null,
        startTime: null,
        endTime: null,
        bidAmountMinor: 450,
        bidStrategy: "LOWEST_COST_WITH_BID_CAP",
      },
      {
        id: "s2",
        name: "S2",
        campaignId: "c1",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ACTIVE",
        issues: [],
        budget: null,
        startTime: null,
        endTime: null,
        bidAmountMinor: null,
        bidStrategy: null,
      },
    ]
    const result = await metaInventoryAdapter.readInventory(inventoryReadInput)
    expect(result).toMatchObject({
      campaigns: [
        { key: "c1", spendCap: "2500.00", bidStrategy: "COST_CAP" },
        { key: "c2", spendCap: null, bidStrategy: null },
      ],
      adSets: [
        {
          key: "s1",
          bidAmount: "4.50",
          bidStrategy: "LOWEST_COST_WITH_BID_CAP",
        },
        { key: "s2", bidAmount: null, bidStrategy: null },
      ],
      unreadFields: { campaign: ["startAt", "endAt"], adSet: [] },
    })
  })

  test("a zero-decimal currency (JPY) keeps the bid as the whole amount", async () => {
    state.lists.adSets = [
      {
        id: "s1",
        name: "S",
        campaignId: "c1",
        configuredStatus: "ACTIVE",
        effectiveStatus: "ACTIVE",
        issues: [],
        budget: null,
        startTime: null,
        endTime: null,
        bidAmountMinor: 300,
        bidStrategy: null,
      },
    ]
    const result = await metaInventoryAdapter.readInventory({
      ...inventoryReadInput,
      currency: "JPY",
    })
    expect(result).toMatchObject({ adSets: [{ bidAmount: "300" }] })
  })

  test("an ad's review verdict is Meta's own word and its reasons keep the keys only", async () => {
    const adBase = {
      name: "A",
      status: "ACTIVE",
      campaign: { id: "c1" },
      adset: { id: "s1" },
      issues_info: [],
    }
    state.lists.ads = [
      {
        ...adBase,
        id: "a1",
        effective_status: "DISAPPROVED",
        ad_review_feedback: [
          { policy: "adult_content", message: "customer facing text" },
        ],
      },
      {
        ...adBase,
        id: "a2",
        effective_status: "PENDING_REVIEW",
        ad_review_feedback: [],
      },
      {
        ...adBase,
        id: "a3",
        effective_status: "ACTIVE",
        ad_review_feedback: [],
      },
    ]
    const result = await metaInventoryAdapter.readInventory(inventoryReadInput)
    expect(result).toMatchObject({
      ads: [
        {
          key: "a1",
          reviewStatus: "DISAPPROVED",
          statusReasons: ["adReview:adult_content"],
        },
        { key: "a2", reviewStatus: "PENDING_REVIEW", statusReasons: [] },
        { key: "a3", reviewStatus: null, statusReasons: [] },
      ],
    })
  })

  test("Meta code 10 (permission not granted or removed) is a permission failure, not a retry", async () => {
    state.outcome = () =>
      Promise.resolve({
        status: "stopped",
        category: "permissionMissing",
        error: new Error("x"),
      })
    expect(
      await metaInventoryAdapter.readInventory(inventoryReadInput),
    ).toEqual({
      outcome: "failed",
      failure: { category: "permission" },
    })
  })

  test("an invalid request is permanent, a provider outage is temporary", async () => {
    state.outcome = () =>
      Promise.resolve({
        status: "stopped",
        category: "invalidRequest",
        error: new Error("x"),
      })
    expect(
      await metaInventoryAdapter.readInventory(inventoryReadInput),
    ).toMatchObject({
      failure: { category: "invalidRequest" },
    })
    state.outcome = () =>
      Promise.resolve({
        status: "stopped",
        category: "providerUnavailable",
        error: new Error("x"),
      })
    expect(
      await metaInventoryAdapter.readInventory(inventoryReadInput),
    ).toMatchObject({
      failure: { category: "transient" },
    })
  })

  test("discovery admits every physical attempt of the account lists and stops as later when refused", async () => {
    state.admit.mockResolvedValue({
      admitted: false,
      reason: "budget",
      retryAfterSeconds: 30,
    })
    state.resolved = async (options: {
      attempts: { onAttempt: () => Promise<void> }
    }) => {
      await options.attempts.onAttempt().catch(() => undefined)
      return {
        sources: [{}],
        accounts: [],
        accountsComplete: false,
        selectedAccountIds: null,
        listedSourcesFor: () => [],
        verifiedSources: [],
        unusableSources: [],
        unreadSources: [],
      }
    }
    const accounts = await metaInventoryAdapter.readAccounts({
      workspaceId: "w1",
      credentialId: "cred-own",
      jobClass: "inventory",
      heartbeat: () => Promise.resolve(),
    })
    expect(accounts.failure).toEqual({
      category: "throttled",
      retryAfterSeconds: 30,
      waitReason: "budget",
    })
    expect(accounts.isComplete).toBe(false)
  })

  test("a complete discovery with a source that needs a reconnect is never complete", async () => {
    state.resolved = () =>
      Promise.resolve({
        sources: [{}],
        accounts: [
          {
            id: "act_1",
            name: "A",
            currency: "USD",
            timezone: "UTC",
            providerStatus: 2,
            accountStatus: "disabled",
          },
        ],
        accountsComplete: true,
        selectedAccountIds: null,
        listedSourcesFor: () => [
          { kind: "workspace", id: "ws-source", workspaceId: "w1" },
        ],
        verifiedSources: [],
        unusableSources: [{ kind: "workspace", id: "dead", workspaceId: "w1" }],
        unreadSources: [],
      })
    const accounts = await metaInventoryAdapter.readAccounts({
      workspaceId: "w1",
      credentialId: "cred-own",
      jobClass: "inventory",
      heartbeat: () => Promise.resolve(),
    })
    expect(accounts.isComplete).toBe(false)
    expect(accounts.accounts[0]).toMatchObject({ status: "disabled" })
    expect(accounts.lostAuthorizations).toEqual([
      { kind: "facebookAdsWorkspace", id: "dead" },
    ])
  })

  test("a source whose list could not be read now keeps what the others listed but makes the listing a retried failure", async () => {
    const listed = { kind: "workspace", id: "ws-source", workspaceId: "w1" }
    const unread = {
      kind: "channel",
      id: "ch-source",
      workspaceId: "w1",
      channel: "messenger",
      integrationId: "i1",
    }
    const resolveWith = (isBlocked: boolean) => () =>
      Promise.resolve({
        sources: [{}, {}],
        accounts: [
          {
            id: "act_1",
            name: "A",
            currency: "USD",
            timezone: "UTC",
            providerStatus: 1,
            accountStatus: "active",
          },
        ],
        accountsComplete: false,
        selectedAccountIds: null,
        listedSourcesFor: () => [listed],
        verifiedSources: [listed],
        unusableSources: [],
        unreadSources: [{ ref: unread, isBlocked }],
      })
    const read = () =>
      metaInventoryAdapter.readAccounts({
        workspaceId: "w1",
        credentialId: "cred-own",
        jobClass: "inventory",
        heartbeat: () => Promise.resolve(),
      })

    state.resolved = resolveWith(false)
    const failed = await read()
    expect(failed).toMatchObject({
      failure: null,
      isComplete: false,
      partialFailure: { category: "transient" },
      verifiedAuthorizations: [
        { kind: "facebookAdsWorkspace", id: "ws-source" },
      ],
    })
    expect(failed.accounts.map((account) => account.accountKey)).toEqual([
      "act_1",
    ])

    // Only closed gates held the unread lists: postponed, like an account's pass.
    state.resolved = resolveWith(true)
    expect((await read()).partialFailure).toEqual({
      category: "throttled",
      waitReason: "providerThrottled",
    })
  })

  test("a run taken over while paginating stops the read at the next request (the heartbeat throws), writing nothing", async () => {
    const { RunSupersededError } = await import("../src/ads-sync/types")
    const result = await metaInventoryAdapter.readInventory({
      ...inventoryReadInput,
      heartbeat: () => Promise.reject(new RunSupersededError()),
    })
    expect(result).toEqual({ outcome: "superseded" })
    expect(state.admit).not.toHaveBeenCalled()
  })

  test("discovery reads every account list from Meta now (fresh), never from a cache or a stale copy", async () => {
    let seen: { fresh?: boolean } | undefined
    state.resolved = (options: { fresh?: boolean }) => {
      seen = options
      return Promise.resolve({
        sources: [{}],
        accounts: [],
        accountsComplete: true,
        selectedAccountIds: null,
        listedSourcesFor: () => [],
        verifiedSources: [],
        unusableSources: [],
        unreadSources: [],
      })
    }
    await metaInventoryAdapter.readAccounts({
      workspaceId: "w1",
      jobClass: "inventory",
      heartbeat: () => Promise.resolve(),
    })
    expect(seen?.fresh).toBe(true)
  })
})
