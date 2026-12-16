import { beforeEach, describe, expect, test, vi } from "vitest"
import type { FacebookAdsContext } from "../src/integration-facebook-ads/graph-reads"

const mocks = vi.hoisted(() => ({
  buildContext: vi.fn(),
  decryptObject: vi.fn(),
  findByWorkspaceIdOrFail: vi.fn(),
  runAction: vi.fn(),
  classifyAdsProviderError: vi.fn(() => ({ category: "invalidRequest" })),
  markInvalidIfUnchanged: vi.fn(() => Promise.resolve()),
  cache: new Map<string, unknown>(),
  cacheKeys: [] as string[],
  tagsByKey: new Map<string, string[] | undefined>(),
}))

vi.mock("../src/integration-context", () => ({
  buildContext: (...args: unknown[]) => mocks.buildContext(...args),
}))

vi.mock("../src/integration-facebook-ads/service", () => ({
  facebookAdsCacheTags: (workspaceId: string) => ({
    lists: `fb-ads:lists:${workspaceId}`,
    insights: `fb-ads:insights:${workspaceId}`,
  }),
  integrationFacebookAdsService: {
    findByWorkspaceIdOrFail: mocks.findByWorkspaceIdOrFail,
    markInvalidIfUnchanged: mocks.markInvalidIfUnchanged,
  },
}))

vi.mock("@chatbotx.io/encryption", () => ({
  encryptedDataSchema: {
    parse: (value: unknown) => value,
  },
  encryptUtils: {
    decryptObject: mocks.decryptObject,
  },
}))

vi.mock("@chatbotx.io/integration-facebook-ads", () => ({
  facebookAdsAuthSchema: {},
  classifyAdsProviderError: mocks.classifyAdsProviderError,
  integration: {
    runAction: mocks.runAction,
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  withCache: async <T>(
    key: string,
    loader: () => Promise<T>,
    _options: { ttl: number; tags?: string[] },
  ) => {
    mocks.cacheKeys.push(key)
    mocks.tagsByKey.set(key, _options.tags)
    if (mocks.cache.has(key)) {
      return mocks.cache.get(key) as T
    }

    const value = await loader()
    mocks.cache.set(key, value)
    return value
  },
}))

const {
  getCachedAdAccounts,
  getCachedAdInsights,
  getCachedCustomAudiences,
  buildFacebookAdsContext,
} = await import("../src/integration-facebook-ads/graph-reads")

describe("Facebook Ads cached queries", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.cache.clear()
    mocks.cacheKeys.length = 0
    mocks.buildContext.mockImplementation((input) => ({ ctx: input }))
    mocks.decryptObject.mockResolvedValue({ accessToken: "token" })
    mocks.findByWorkspaceIdOrFail.mockImplementation((workspaceId: string) =>
      Promise.resolve({
        id: `facebook-ads-${workspaceId}`,
        workspaceId,
        auth: { encrypted: true },
      }),
    )
    mocks.runAction.mockImplementation((action: string) => {
      if (action === "getAdAccounts") {
        return Promise.resolve([{ id: "act_1", name: "One" }])
      }
      if (action === "getAdInsights") {
        return Promise.resolve([{ ad_id: "ad-1", spend: "1.00" }])
      }
      if (action === "getCustomAudiences") {
        return Promise.resolve([{ id: "aud-1", name: "Audience" }])
      }
      throw new Error(`Unexpected action: ${action}`)
    })
  })

  test("caches ad accounts for the same workspace", async () => {
    await getCachedAdAccounts("ws-1")
    await getCachedAdAccounts("ws-1")

    expect(mocks.cacheKeys).toEqual([
      "fb-ads:ad-accounts:ws-1",
      "fb-ads:ad-accounts:ws-1",
    ])
    expect(mocks.runAction).toHaveBeenCalledTimes(1)
    expect(mocks.runAction).toHaveBeenCalledWith("getAdAccounts", {
      ctx: expect.objectContaining({
        ctx: expect.objectContaining({ workspaceId: "ws-1" }),
      }),
    })
  })

  test("scopes ad account and insight cache keys by workspace", async () => {
    await getCachedAdAccounts("ws-1")
    await getCachedAdAccounts("ws-2")
    await getCachedAdInsights({
      workspaceId: "ws-1",
      adAccountId: "act_1",
      since: "2026-08-01",
      until: "2026-08-11",
      getContext: () => buildFacebookAdsContext("ws-1"),
    })
    await getCachedAdInsights({
      workspaceId: "ws-2",
      adAccountId: "act_1",
      since: "2026-08-01",
      until: "2026-08-11",
      getContext: () => buildFacebookAdsContext("ws-2"),
    })

    expect(mocks.cacheKeys).toContain("fb-ads:ad-accounts:ws-1")
    expect(mocks.cacheKeys).toContain("fb-ads:ad-accounts:ws-2")
    expect(mocks.cacheKeys).toContain(
      "fb-ads:insights:v3:ws-1:act_1:2026-08-01:2026-08-11",
    )
    expect(mocks.cacheKeys).toContain(
      "fb-ads:insights:v3:ws-2:act_1:2026-08-01:2026-08-11",
    )
    expect(new Set(mocks.cacheKeys).size).toBe(mocks.cacheKeys.length)
    expect(mocks.runAction).toHaveBeenCalledTimes(4)
  })

  test("uses a separate cache key namespace for daily insights and forwards timeIncrement", async () => {
    await getCachedAdInsights({
      workspaceId: "ws-1",
      adAccountId: "act_1",
      since: "2026-08-01",
      until: "2026-08-11",
      getContext: () => buildFacebookAdsContext("ws-1"),
    })
    await getCachedAdInsights({
      workspaceId: "ws-1",
      adAccountId: "act_1",
      since: "2026-08-01",
      until: "2026-08-11",
      timeIncrement: 1,
      getContext: () => buildFacebookAdsContext("ws-1"),
    })

    expect(mocks.cacheKeys).toEqual([
      "fb-ads:insights:v3:ws-1:act_1:2026-08-01:2026-08-11",
      "fb-ads:insights-daily:v2:ws-1:act_1:2026-08-01:2026-08-11",
    ])
    expect(mocks.runAction).toHaveBeenCalledWith("getAdInsights", {
      ctx: expect.objectContaining({
        ctx: expect.objectContaining({ workspaceId: "ws-1" }),
      }),
      props: {
        adAccountId: "act_1",
        since: "2026-08-01",
        until: "2026-08-11",
        timeIncrement: 1,
      },
    })
  })

  test("accepts a context resolver from a different source (e.g. a box's per-integration connection) — getContext is generic, not tied to buildFacebookAdsContext", async () => {
    // Mirrors the shape `buildMessagingAdsContext`
    // (`@chatbotx.io/business/messaging-ads-connection`) produces — the Ads
    // dashboard's per-source context routing (`ads-analytics/service.ts`'s
    // `buildContextResolverBySource`) passes resolvers like this one
    // interchangeably with `buildFacebookAdsContext`'s.
    const boxContext = {
      storagePrefix: "ws-1",
      auth: { authType: "custom" as const, accessToken: "box-token" },
      authStore: { load: vi.fn(), save: vi.fn() },
      integrationDetail: { id: "conn_1" },
      uploader: {},
      platform: {},
    } as unknown as FacebookAdsContext

    await getCachedAdInsights({
      workspaceId: "ws-1",
      adAccountId: "act_9",
      since: "2026-08-01",
      until: "2026-08-11",
      getContext: () => Promise.resolve(boxContext),
    })

    expect(mocks.runAction).toHaveBeenCalledWith("getAdInsights", {
      ctx: boxContext,
      props: {
        adAccountId: "act_9",
        since: "2026-08-01",
        until: "2026-08-11",
      },
    })
    // The resolver used, not buildFacebookAdsContext's own buildContext path.
    expect(mocks.buildContext).not.toHaveBeenCalled()
  })

  test("scopes custom audience cache keys by workspace and ad account", async () => {
    await getCachedCustomAudiences({
      workspaceId: "ws-1",
      adAccountId: "act_1",
    })
    await getCachedCustomAudiences({
      workspaceId: "ws-1",
      adAccountId: "act_2",
    })

    expect(mocks.cacheKeys).toEqual([
      "fb-ads:custom-audiences:ws-1:act_1",
      "fb-ads:custom-audiences:ws-1:act_2",
    ])
    expect(mocks.runAction).toHaveBeenCalledTimes(2)
  })
})

describe("Facebook Ads token invalidation", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.cache.clear()
    mocks.buildContext.mockImplementation((input) => ({ ctx: input }))
    mocks.decryptObject.mockResolvedValue({ accessToken: "token" })
    mocks.findByWorkspaceIdOrFail.mockResolvedValue({
      id: "fb-ads-row",
      workspaceId: "ws-1",
      auth: { encrypted: "as-read" },
    })
    mocks.classifyAdsProviderError.mockReturnValue({
      category: "invalidRequest",
    })
  })

  test("a token error flags the row it read, conditioned on the auth it read, and rethrows", async () => {
    mocks.classifyAdsProviderError.mockReturnValue({ category: "tokenInvalid" })
    mocks.runAction.mockRejectedValue(new Error("expired"))

    await expect(getCachedAdAccounts("ws-1")).rejects.toThrow("expired")

    expect(mocks.markInvalidIfUnchanged).toHaveBeenCalledWith({
      id: "fb-ads-row",
      workspaceId: "ws-1",
      authSnapshot: { encrypted: "as-read" },
    })
  })

  test("a permission or throttle error never invalidates", async () => {
    mocks.classifyAdsProviderError.mockReturnValue({
      category: "permissionMissing",
    })
    mocks.runAction.mockRejectedValue(new Error("no access"))

    await expect(getCachedAdAccounts("ws-1")).rejects.toThrow("no access")

    expect(mocks.markInvalidIfUnchanged).not.toHaveBeenCalled()
  })

  test("an undecryptable auth blob flags the row it read and rethrows", async () => {
    mocks.decryptObject.mockRejectedValue(new Error("bad auth tag"))

    await expect(buildFacebookAdsContext("ws-1")).rejects.toThrow(
      "bad auth tag",
    )

    expect(mocks.markInvalidIfUnchanged).toHaveBeenCalledWith({
      id: "fb-ads-row",
      workspaceId: "ws-1",
      authSnapshot: { encrypted: "as-read" },
    })
  })

  test("an invalidation failure never replaces the original provider error", async () => {
    mocks.classifyAdsProviderError.mockReturnValue({ category: "tokenInvalid" })
    mocks.markInvalidIfUnchanged.mockRejectedValue(new Error("db down"))
    mocks.runAction.mockRejectedValue(new Error("expired"))

    await expect(getCachedAdAccounts("ws-1")).rejects.toThrow("expired")
  })

  test("an invalidation failure never replaces the decrypt error", async () => {
    mocks.decryptObject.mockRejectedValue(new Error("bad auth tag"))
    mocks.markInvalidIfUnchanged.mockRejectedValue(new Error("redis down"))

    await expect(buildFacebookAdsContext("ws-1")).rejects.toThrow(
      "bad auth tag",
    )
  })
})

describe("Facebook Ads cache tags", () => {
  test("short-TTL lists and long-TTL insights use different tag sets, so a list write cannot shorten the insights index", async () => {
    mocks.tagsByKey.clear()
    mocks.cache.clear()
    mocks.runAction.mockResolvedValue([])
    mocks.findByWorkspaceIdOrFail.mockResolvedValue({
      id: "fb-ads-row",
      workspaceId: "ws-1",
      auth: {},
    })
    mocks.decryptObject.mockResolvedValue({ accessToken: "token" })
    mocks.buildContext.mockImplementation((input) => ({ ctx: input }))
    await getCachedAdAccounts("ws-1")
    await getCachedAdInsights({
      workspaceId: "ws-1",
      adAccountId: "act_1",
      since: "2026-01-01",
      until: "2026-01-02",
      getContext: () => buildFacebookAdsContext("ws-1"),
    })

    const [listTags, insightTags] = [...mocks.tagsByKey.values()]
    expect(listTags).toEqual(["fb-ads:lists:ws-1"])
    expect(insightTags).toEqual(["fb-ads:insights:ws-1"])
  })
})
