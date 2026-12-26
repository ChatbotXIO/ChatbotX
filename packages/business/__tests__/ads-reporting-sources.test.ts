import { beforeEach, describe, expect, test, vi } from "vitest"
import { ZodError } from "zod"

// ---------------------------------------------------------------------------
// resolveReportingSources / readAccountThroughCandidates — which credentials
// the workspace reports through, which are never called, how accounts are
// deduplicated and how a read fails over. Services, context builders, Redis and
// Graph readers are mocked at the module boundary; the error classification
// and the throttle gate run for real.
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const gates = new Map<string, unknown>()
  const cache = new Map<string, unknown>()
  return {
    gates,
    cache,
    adAccountSelection: vi.fn(),
    findWorkspaceRow: vi.fn(),
    listConnectionRows: vi.fn(),
    listReportingAdAccounts: vi.fn(),
    buildFacebookAdsContext: vi.fn(),
    buildMessagingAdsContext: vi.fn(),
    markInvalid: vi.fn(),
    put: vi.fn((key: string, value: unknown) => {
      gates.set(key, value)
      return Promise.resolve()
    }),
    getAll: vi.fn((keys: string[]) =>
      Promise.resolve(
        Object.fromEntries(
          keys.flatMap((k) => (gates.has(k) ? [[k, true]] : [])),
        ),
      ),
    ),
    inFlight: { current: 0, max: 0 },
  }
})

vi.mock("../src/ads-settings/service", () => ({
  adsSettingsService: { getAdAccountSelection: mocks.adAccountSelection },
}))

vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: { put: mocks.put, getAll: mocks.getAll },
}))

vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: { parse: (value: unknown) => value },
  isMalformedEncryptedData: (error: Error) => error.name === "Malformed",
  encryptUtils: {
    decryptObject: (blob: { accessToken?: string; expiresAt?: string }) =>
      blob.accessToken
        ? Promise.resolve(blob)
        : Promise.reject(new Error("undecodable")),
  },
}))

vi.mock("@chatbotx.io/integration-facebook-ads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-facebook-ads")
  >()),
  listReportingAdAccounts: mocks.listReportingAdAccounts,
  facebookAdsAuthSchema: {},
}))

vi.mock("../src/integration-facebook-ads/service", () => ({
  integrationFacebookAdsService: { findByWorkspaceId: mocks.findWorkspaceRow },
}))

vi.mock("../src/messaging-ads-connection/service", () => ({
  messagingAdsConnectionService: {
    listForWorkspaceWithLabels: mocks.listConnectionRows,
  },
}))

vi.mock("../src/messaging-ads-connection/context", () => {
  class MessagingAdsReconnectRequiredException extends Error {}
  return {
    MessagingAdsReconnectRequiredException,
    buildMessagingAdsContext: mocks.buildMessagingAdsContext,
  }
})

vi.mock("../src/integration-facebook-ads/graph-reads", async () => {
  const { classifyAdsProviderError } = await import(
    "@chatbotx.io/integration-facebook-ads"
  )
  return {
    buildFacebookAdsContext: mocks.buildFacebookAdsContext,
    withTokenInvalidation: async (
      ctx: { connection: { markInvalidIfUnchanged: () => Promise<void> } },
      run: () => Promise<unknown>,
    ) => {
      try {
        return await run()
      } catch (error) {
        if (classifyAdsProviderError(error).category === "tokenInvalid") {
          await ctx.connection.markInvalidIfUnchanged()
        }
        throw error
      }
    },
  }
})

vi.mock("../src/swr-cache", () => {
  class SwrBlockedError extends Error {}
  return {
    SwrBlockedError,
    getOrRevalidate: async (input: {
      key: string
      fetch: () => Promise<unknown>
      isBlocked?: () => Promise<boolean>
    }) => {
      const cached = mocks.cache.get(input.key)
      if (await input.isBlocked?.()) {
        if (cached !== undefined) {
          return cached
        }
        throw new SwrBlockedError("blocked")
      }
      if (cached !== undefined) {
        return cached
      }
      const value = await input.fetch()
      mocks.cache.set(input.key, value)
      return value
    },
  }
})

const { FacebookAdsException, GraphReadStoppedError } = await import(
  "@chatbotx.io/integration-facebook-ads"
)
const {
  channelIntegrationLabel,
  createReportRequestScope,
  readAccountThroughCandidates,
  resolveReportingSources,
} = await import("../src/ads-analytics/reporting-sources")
const { findAdsThrottleGate, openAdsThrottleGate } = await import(
  "../src/ads-analytics/throttle-gate"
)
const { MessagingAdsReconnectRequiredException } = await import(
  "../src/messaging-ads-connection/context"
)

const WORKSPACE = "ws_1"
const FUTURE = new Date(Date.now() + 86_400_000).toISOString()
const PAST = new Date(Date.now() - 86_400_000).toISOString()

const account = (id: string, status = 1) => ({
  id,
  name: `Name ${id}`,
  currency: "USD",
  timezone_name: "UTC",
  account_status: status,
})

const workspaceRow = (over: Record<string, unknown> = {}) => ({
  id: "w1",
  status: "active",
  auth: { accessToken: "tok-w", expiresAt: FUTURE },
  ...over,
})

type Channel = "whatsapp" | "messenger" | "instagram"
const connectionRow = (
  id: string,
  channel: Channel,
  over: Record<string, unknown> = {},
) => ({
  id,
  channel,
  status: "active",
  auth: { accessToken: `tok-${id}`, expiresAt: FUTURE },
  integrationWhatsappId: channel === "whatsapp" ? `iw_${id}` : null,
  integrationMessengerId: channel === "messenger" ? `im_${id}` : null,
  integrationInstagramId: channel === "instagram" ? `ii_${id}` : null,
  integrationWhatsapp:
    channel === "whatsapp"
      ? { name: "WA", displayPhoneNumber: "+84 90" }
      : null,
  integrationMessenger: channel === "messenger" ? { name: "My Page" } : null,
  integrationInstagram:
    channel === "instagram" ? { name: "IG", username: "my_ig" } : null,
  ...over,
})

const ctxFor = (token: string, status = "active") => ({
  auth: { accessToken: token },
  integrationDetail: { status },
  connection: { markInvalidIfUnchanged: mocks.markInvalid },
})

const graphError = (code: number, status = 400) =>
  new FacebookAdsException("graph", status, code, undefined)

const sourceCall = (sourceId: string) =>
  ({ target: { kind: "source", sourceId } }) as const

const accountCall = (
  adAccountId: string,
  businessUseCase: "ads_insights" | "ads_management",
) =>
  ({
    target: { kind: "account", adAccountId, businessUseCase },
  }) as const

beforeEach(() => {
  vi.clearAllMocks()
  mocks.gates.clear()
  mocks.cache.clear()
  mocks.inFlight.current = 0
  mocks.inFlight.max = 0
  mocks.adAccountSelection.mockResolvedValue({ meta: null, tiktok: null })
  mocks.findWorkspaceRow.mockResolvedValue(undefined)
  mocks.listConnectionRows.mockResolvedValue([])
  mocks.listReportingAdAccounts.mockImplementation(async (token: string) => ({
    data: [account(`act_${token}`)],
    truncated: false,
  }))
  mocks.buildFacebookAdsContext.mockResolvedValue(ctxFor("tok-w"))
  mocks.buildMessagingAdsContext.mockImplementation(
    async (ref: { integrationId: string }) =>
      ctxFor(`tok-${ref.integrationId}`),
  )
})

describe("resolveReportingSources enumeration", () => {
  test("reads each table once and labels every channel from its own label source", async () => {
    mocks.findWorkspaceRow.mockResolvedValue(workspaceRow())
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("3", "whatsapp"),
      connectionRow("2", "messenger"),
      connectionRow("1", "instagram"),
    ])

    const result = await resolveReportingSources(WORKSPACE)

    expect(mocks.findWorkspaceRow).toHaveBeenCalledTimes(1)
    expect(mocks.listConnectionRows).toHaveBeenCalledTimes(1)
    expect(mocks.listConnectionRows).toHaveBeenCalledWith(WORKSPACE)
    expect(result.sources.map((s) => [s.kind, s.label])).toEqual([
      ["workspace", null],
      ["channel", "my_ig"],
      ["channel", "My Page"],
      ["channel", "WA — +84 90"],
    ])
  })

  test("reports invalid, expired and undecodable sources as reconnectRequired and never calls Graph for them", async () => {
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger", { status: "invalid" }),
      connectionRow("2", "messenger", {
        auth: { accessToken: "x", expiresAt: PAST },
      }),
      connectionRow("3", "instagram", { auth: { broken: true } }),
    ])

    const result = await resolveReportingSources(WORKSPACE)

    expect(result.sources.map((s) => s.health)).toEqual([
      "reconnectRequired",
      "reconnectRequired",
      "reconnectRequired",
    ])
    expect(mocks.listReportingAdAccounts).not.toHaveBeenCalled()
    expect(mocks.buildMessagingAdsContext).not.toHaveBeenCalled()
    expect(result.accountsComplete).toBe(true)
  })

  test("deduplicates accounts, keeps every listing source and orders reads workspace first, then channel, then id", async () => {
    mocks.findWorkspaceRow.mockResolvedValue(workspaceRow())
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("10", "messenger"),
      connectionRow("9", "messenger"),
      connectionRow("5", "instagram"),
    ])
    mocks.listReportingAdAccounts.mockImplementation(async (token: string) => ({
      data: [account("act_shared"), account(`act_${token}`)],
      truncated: false,
    }))

    const result = await resolveReportingSources(WORKSPACE)

    expect(result.accounts.map((a) => a.id)).toEqual([
      "act_shared",
      "act_tok-w",
      "act_tok-ii_5",
      "act_tok-im_9",
      "act_tok-im_10",
    ])
    expect(result.candidatesFor("act_shared").map((s) => s.id)).toEqual([
      "w1",
      "5",
      "9",
      "10",
    ])
    expect(result.candidatesFor("act_tok-im_10").map((s) => s.id)).toEqual([
      "10",
      "w1",
      "5",
      "9",
    ])
  })

  test("an explicitly requested unknown account is a candidate of every usable source, including a truncated one", async () => {
    mocks.findWorkspaceRow.mockResolvedValue(workspaceRow())
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
      connectionRow("2", "messenger", { status: "invalid" }),
    ])
    mocks.listReportingAdAccounts.mockImplementation(async (token: string) => ({
      data: [account(`act_${token}`)],
      truncated: token === "tok-im_1",
    }))

    const result = await resolveReportingSources(WORKSPACE)

    expect(result.accountsComplete).toBe(false)
    expect(result.candidatesFor("act_missing").map((s) => s.id)).toEqual([
      "w1",
      "1",
    ])
  })

  test("maps Meta account_status codes and keeps the raw code", async () => {
    mocks.findWorkspaceRow.mockResolvedValue(workspaceRow())
    mocks.listReportingAdAccounts.mockResolvedValue({
      data: [
        account("a", 1),
        account("b", 101),
        account("c", 999),
        account("d", 9),
        account("e", 100),
      ],
      truncated: false,
    })

    const { accounts } = await resolveReportingSources(WORKSPACE)

    expect(accounts.map((a) => [a.accountStatus, a.providerStatus])).toEqual([
      ["active", 1],
      ["closed", 101],
      ["other", 999],
      ["inGracePeriod", 9],
      ["pendingClosure", 100],
    ])
  })

  test("lists at most 5 sources at once", async () => {
    mocks.listConnectionRows.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) =>
        connectionRow(String(index + 1), "messenger"),
      ),
    )
    mocks.listReportingAdAccounts.mockImplementation(async (token: string) => {
      mocks.inFlight.current += 1
      mocks.inFlight.max = Math.max(mocks.inFlight.max, mocks.inFlight.current)
      await new Promise((resolve) => setTimeout(resolve, 2))
      mocks.inFlight.current -= 1
      return { data: [account(`act_${token}`)], truncated: false }
    })

    const result = await resolveReportingSources(WORKSPACE)

    expect(result.accounts).toHaveLength(12)
    expect(mocks.inFlight.max).toBeLessThanOrEqual(5)
  })
})

describe("resolveReportingSources health", () => {
  test("a 190 on the list marks the source reconnectRequired; a throttle or outage marks it temporarilyUnavailable", async () => {
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
      connectionRow("2", "messenger"),
      connectionRow("3", "messenger"),
    ])
    const failures: Record<string, Error> = {
      "tok-im_1": graphError(190),
      "tok-im_2": graphError(80_004),
      "tok-im_3": new FacebookAdsException("down", 503, "facebookAdsError"),
    }
    mocks.listReportingAdAccounts.mockImplementation((token: string) =>
      Promise.reject(failures[token]),
    )

    const result = await resolveReportingSources(WORKSPACE)

    expect(result.sources.map((s) => s.health)).toEqual([
      "reconnectRequired",
      "temporarilyUnavailable",
      "temporarilyUnavailable",
    ])
    expect(mocks.markInvalid).toHaveBeenCalledTimes(1)
    expect(result.accountsComplete).toBe(false)
  })

  test("a fresh read names the healthy sources it could not read now, and whether a gate held them (what the sync retries)", async () => {
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
      connectionRow("2", "messenger"),
      connectionRow("3", "messenger"),
    ])
    await openAdsThrottleGate({
      ...sourceCall("3"),
      error: graphError(80_004),
    })
    mocks.listReportingAdAccounts.mockImplementation((token: string) =>
      token === "tok-im_1"
        ? Promise.resolve({ data: [account("act_1")], truncated: false })
        : Promise.reject(
            new FacebookAdsException("down", 503, "facebookAdsError"),
          ),
    )

    const result = await resolveReportingSources(WORKSPACE, { fresh: true })

    expect(result.accountsComplete).toBe(false)
    expect(result.verifiedSources.map((ref) => ref.id)).toEqual([
      sourceCall("1").target.sourceId,
    ])
    expect(
      result.unreadSources.map(({ ref, isBlocked }) => [ref.id, isBlocked]),
    ).toEqual([
      [sourceCall("2").target.sourceId, false],
      [sourceCall("3").target.sourceId, true],
    ])
    expect(result.accounts.map((a) => a.id)).toEqual(["act_1"])
  })

  test("a throttle answer opens the gate; the next resolution makes no Graph call (cold: unavailable, warm: stale list)", async () => {
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
      connectionRow("2", "messenger"),
    ])
    mocks.listReportingAdAccounts.mockImplementation((token: string) =>
      token === "tok-im_1"
        ? Promise.resolve({ data: [account("act_1")], truncated: false })
        : Promise.reject(graphError(80_004)),
    )
    await resolveReportingSources(WORKSPACE)
    expect(await findAdsThrottleGate(sourceCall("2"))).toBe("account")
    // Source 1 is cached and now stale-gated; source 2 has nothing cached.
    await openAdsThrottleGate({
      ...sourceCall("1"),
      error: graphError(80_004),
    })
    mocks.listReportingAdAccounts.mockClear()

    const result = await resolveReportingSources(WORKSPACE)

    expect(mocks.listReportingAdAccounts).not.toHaveBeenCalled()
    expect(result.sources.map((s) => s.health)).toEqual([
      "connected",
      "temporarilyUnavailable",
    ])
    expect(result.accounts.map((a) => a.id)).toEqual(["act_1"])
  })

  test("a gate that opens after the first page aborts the list: temporarilyUnavailable and nothing cached", async () => {
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
    ])
    mocks.listReportingAdAccounts.mockImplementation(
      async (
        _token: string,
        options: { shouldStop: () => Promise<boolean> },
      ) => {
        expect(await options.shouldStop()).toBe(false)
        await openAdsThrottleGate({
          ...sourceCall("1"),
          error: graphError(80_004),
        })
        if (await options.shouldStop()) {
          throw new GraphReadStoppedError()
        }
        return { data: [account("act_1")], truncated: false }
      },
    )

    const first = await resolveReportingSources(WORKSPACE)
    const second = await resolveReportingSources(WORKSPACE)

    expect(first.sources.map((s) => s.health)).toEqual([
      "temporarilyUnavailable",
    ])
    expect(first.accounts).toEqual([])
    // Nothing was cached for the aborted read: the still-open gate finds no stale list.
    expect(second.accounts).toEqual([])
    expect(mocks.listReportingAdAccounts).toHaveBeenCalledTimes(1)
  })

  test("an app-level gate blocks every source", async () => {
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
    ])
    await openAdsThrottleGate({ ...sourceCall("1"), error: graphError(4) })

    const result = await resolveReportingSources(WORKSPACE)

    expect(mocks.listReportingAdAccounts).not.toHaveBeenCalled()
    expect(result.sources[0]?.health).toBe("temporarilyUnavailable")
  })
})

describe("sourcesFingerprint", () => {
  const base = async () => {
    mocks.findWorkspaceRow.mockResolvedValue(workspaceRow())
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
      connectionRow("2", "whatsapp"),
    ])
    return (await resolveReportingSources(WORKSPACE)).sourcesFingerprint
  }

  test("is stable for identical rows", async () => {
    const first = await base()
    expect(await base()).toBe(first)
  })

  test.each([
    [
      "connect",
      () =>
        mocks.listConnectionRows.mockResolvedValue([
          connectionRow("1", "messenger"),
          connectionRow("2", "whatsapp"),
          connectionRow("3", "instagram"),
        ]),
    ],
    [
      "reconnect (new auth)",
      () =>
        mocks.listConnectionRows.mockResolvedValue([
          connectionRow("1", "messenger", {
            auth: { accessToken: "new", expiresAt: FUTURE },
          }),
          connectionRow("2", "whatsapp"),
        ]),
    ],
    [
      "invalidation",
      () =>
        mocks.listConnectionRows.mockResolvedValue([
          connectionRow("1", "messenger", { status: "invalid" }),
          connectionRow("2", "whatsapp"),
        ]),
    ],
    [
      "disconnect or FK-cascade deletion of a channel integration",
      () =>
        mocks.listConnectionRows.mockResolvedValue([
          connectionRow("1", "messenger"),
        ]),
    ],
    [
      "workspace disconnect",
      () => mocks.findWorkspaceRow.mockResolvedValue(undefined),
    ],
  ])("changes on %s", async (_name, mutate) => {
    const before = await base()
    mutate()

    const after = (await resolveReportingSources(WORKSPACE)).sourcesFingerprint

    expect(after).not.toBe(before)
  })

  test("a reconnected source reads a fresh list instead of the old token's cached one", async () => {
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
    ])
    await resolveReportingSources(WORKSPACE)
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger", {
        auth: { accessToken: "new", expiresAt: FUTURE },
      }),
    ])

    await resolveReportingSources(WORKSPACE)

    expect(mocks.listReportingAdAccounts).toHaveBeenCalledTimes(2)
  })
})

describe("readAccountThroughCandidates", () => {
  const refs = async () => {
    mocks.findWorkspaceRow.mockResolvedValue(workspaceRow())
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
      connectionRow("2", "messenger"),
    ])
    return (await resolveReportingSources(WORKSPACE)).candidatesFor("act_x")
  }
  const run = async (
    read: (
      ctx: { auth: { accessToken: string } },
      shouldStop: () => Promise<boolean>,
    ) => Promise<string>,
    scope = createReportRequestScope(),
  ) =>
    readAccountThroughCandidates({
      adAccountId: "act_x",
      candidates: await refs(),
      businessUseCase: "ads_insights",
      scope,
      read,
    })

  test("a 190 invalidates only that source and the next candidate answers", async () => {
    const result = await run((ctx) =>
      ctx.auth.accessToken === "tok-w"
        ? Promise.reject(graphError(190))
        : Promise.resolve(ctx.auth.accessToken),
    )

    expect(result).toMatchObject({ status: "ok", value: "tok-im_1" })
    expect(mocks.markInvalid).toHaveBeenCalledTimes(1)
  })

  test("losing access to the account moves on without invalidating anything", async () => {
    const result = await run((ctx) =>
      ctx.auth.accessToken === "tok-im_2"
        ? Promise.resolve("ok")
        : Promise.reject(graphError(200)),
    )

    expect(result).toMatchObject({ status: "ok", source: { id: "2" } })
    expect(mocks.markInvalid).not.toHaveBeenCalled()
  })

  test("a throttle answer stops the cascade and opens the account gate", async () => {
    const read = vi.fn().mockRejectedValue(graphError(80_004))

    const result = await run(read)

    expect(result).toMatchObject({
      status: "stopped",
      category: "accountThrottled",
    })
    expect(read).toHaveBeenCalledTimes(1)
    // Code 80004 names the ads_management bucket, not the caller's ads_insights.
    expect(
      await findAdsThrottleGate(accountCall("act_x", "ads_management")),
    ).toBe("account")
    expect(
      await findAdsThrottleGate(accountCall("act_x", "ads_insights")),
    ).toBeNull()
  })

  test("a gate that is already set blocks the read without calling Meta", async () => {
    await openAdsThrottleGate({
      ...accountCall("act_x", "ads_insights"),
      error: graphError(80_000),
    })
    const read = vi.fn().mockResolvedValue("ok")

    const result = await run(read)

    expect(result).toEqual({ status: "blocked", gate: "account" })
    expect(read).not.toHaveBeenCalled()
  })

  test("a gate opened while the read is paging stops it at the next request and blocks, without failover", async () => {
    const read = vi.fn(
      async (_ctx: unknown, shouldStop: () => Promise<boolean>) => {
        expect(await shouldStop()).toBe(false)
        await openAdsThrottleGate({
          ...accountCall("act_x", "ads_insights"),
          error: graphError(80_000),
        })
        if (await shouldStop()) {
          throw new GraphReadStoppedError()
        }
        return "ok"
      },
    )

    const result = await run(read)

    expect(result).toEqual({ status: "blocked", gate: "account" })
    expect(read).toHaveBeenCalledTimes(1)
  })

  test("a provider outage stops the cascade without a gate", async () => {
    const read = vi
      .fn()
      .mockRejectedValue(
        new FacebookAdsException("down", 503, "facebookAdsError"),
      )

    const result = await run(read)

    expect(result).toMatchObject({
      status: "stopped",
      category: "providerUnavailable",
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(
      await findAdsThrottleGate(accountCall("act_x", "ads_insights")),
    ).toBeNull()
  })

  test("is exhausted after every candidate failed over, each tried once", async () => {
    const read = vi.fn().mockRejectedValue(graphError(200))

    const result = await run(read)

    expect(result).toMatchObject({ status: "exhausted" })
    expect(read).toHaveBeenCalledTimes(3)
  })

  test("an empty candidate list is its own outcome", async () => {
    const result = await readAccountThroughCandidates({
      adAccountId: "act_x",
      candidates: [],
      businessUseCase: "ads_insights",
      scope: createReportRequestScope(),
      read: () => Promise.resolve("ok"),
    })

    expect(result).toEqual({ status: "noCandidates" })
  })

  test("candidates that failed over earlier in the request stay in attempts with their reason", async () => {
    const scope = createReportRequestScope()
    await run(
      (ctx) =>
        ctx.auth.accessToken === "tok-w"
          ? Promise.reject(graphError(190))
          : Promise.reject(graphError(200)),
      scope,
    )
    const read = vi.fn().mockResolvedValue("ok")

    const result = await run(read, scope)

    expect(read).not.toHaveBeenCalled()
    expect(result).toMatchObject({ status: "exhausted" })
    expect(
      result.status === "exhausted"
        ? result.attempts.map((a) => [a.source.id, a.reason])
        : [],
    ).toEqual([
      ["w1", "tokenInvalid"],
      ["1", "permissionMissing"],
      ["2", "permissionMissing"],
    ])
  })

  test("builds each source's context once per request scope", async () => {
    const scope = createReportRequestScope()
    await run((ctx) => Promise.resolve(ctx.auth.accessToken), scope)
    await run((ctx) => Promise.resolve(ctx.auth.accessToken), scope)

    // Once for the list during resolution, once for the first read.
    expect(mocks.buildFacebookAdsContext).toHaveBeenCalledTimes(2)
  })

  test.each([
    ["is invalid", new MessagingAdsReconnectRequiredException()],
    [
      "has malformed stored auth",
      Object.assign(new Error("odd hex"), { name: "Malformed" }),
    ],
    ["has auth that fails its schema", new ZodError([])],
  ])("a source whose row %s is skipped as unusable", async (_name, failure) => {
    mocks.buildFacebookAdsContext.mockRejectedValue(failure)

    const result = await run((ctx) => Promise.resolve(ctx.auth.accessToken))

    expect(result).toMatchObject({ status: "ok", value: "tok-im_1" })
  })

  test("a transient context failure stops without failover and a later read rebuilds", async () => {
    const scope = createReportRequestScope()
    const read = vi.fn((ctx: { auth: { accessToken: string } }) =>
      Promise.resolve(ctx.auth.accessToken),
    )
    const candidates = await refs()
    mocks.buildFacebookAdsContext.mockRejectedValueOnce(new Error("db down"))
    const input = {
      adAccountId: "act_x",
      candidates,
      businessUseCase: "ads_insights",
      scope,
      read,
    } as const

    const first = await readAccountThroughCandidates(input)
    const second = await readAccountThroughCandidates(input)

    expect(first).toMatchObject({
      status: "stopped",
      category: "providerUnavailable",
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(second).toMatchObject({ status: "ok", value: "tok-w" })
  })

  test("a workspace connection that went invalid mid-request is not called", async () => {
    mocks.buildFacebookAdsContext.mockResolvedValue(ctxFor("tok-w", "invalid"))
    const read = vi.fn((ctx: { auth: { accessToken: string } }) =>
      Promise.resolve(ctx.auth.accessToken),
    )

    const result = await run(read)

    expect(result).toMatchObject({ status: "ok", value: "tok-im_1" })
    expect(read).toHaveBeenCalledTimes(1)
  })

  test("a channel source invalidated mid-request lists as reconnectRequired", async () => {
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
    ])
    mocks.buildMessagingAdsContext.mockRejectedValue(
      new MessagingAdsReconnectRequiredException(),
    )

    const result = await resolveReportingSources(WORKSPACE)

    expect(result.sources[0]?.health).toBe("reconnectRequired")
  })
})

describe("channelIntegrationLabel", () => {
  test("names each channel's integration by the field people recognise it by", () => {
    const fields = {
      name: "Acme",
      username: "acme_ig",
      displayPhoneNumber: "+84 90 000 0000",
    }

    expect([
      channelIntegrationLabel("messenger", fields),
      channelIntegrationLabel("instagram", fields),
      channelIntegrationLabel("whatsapp", fields),
    ]).toEqual(["Acme", "acme_ig", "Acme — +84 90 000 0000"])
  })

  test("falls back to the name, and to null without an integration", () => {
    expect(channelIntegrationLabel("instagram", { name: "Acme" })).toBe("Acme")
    expect(channelIntegrationLabel("whatsapp", { name: "Acme" })).toBe("Acme")
    expect(
      channelIntegrationLabel("whatsapp", { displayPhoneNumber: "+84 90" }),
    ).toBe("+84 90")
    expect(channelIntegrationLabel("whatsapp", null)).toBeNull()
  })
})

describe("resolveReportingSources ad account selection", () => {
  const twoSources = () => {
    mocks.findWorkspaceRow.mockResolvedValue(workspaceRow())
    mocks.listConnectionRows.mockResolvedValue([
      connectionRow("1", "messenger"),
    ])
  }

  test("every account is listed when nothing was chosen", async () => {
    twoSources()

    const result = await resolveReportingSources(WORKSPACE)

    expect(result.selectedAccountIds).toBeNull()
    expect(result.accounts.map((a) => a.id)).toHaveLength(2)
  })

  test("only the chosen accounts are listed, and the rest come back on request", async () => {
    twoSources()
    const all = (await resolveReportingSources(WORKSPACE)).accounts.map(
      (a) => a.id,
    )
    const [chosen] = all
    mocks.adAccountSelection.mockResolvedValue({ meta: [chosen], tiktok: null })

    const narrowed = await resolveReportingSources(WORKSPACE)
    const everything = await resolveReportingSources(WORKSPACE, {
      includeUnselected: true,
    })

    expect(narrowed.accounts.map((a) => a.id)).toEqual([chosen])
    expect(narrowed.selectedAccountIds).toEqual(new Set([chosen]))
    expect(everything.accounts.map((a) => a.id)).toEqual(all)
  })
})
