import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const {
  mockFindWithIntegrationsById,
  mockInvalidateCacheKeys,
  mockRefreshProfileSnapshot,
  mockResolveIntegrationContext,
  mockRunChannelHandler,
  cache,
  failureStore,
  mockStoreGet,
  mockStorePut,
  mockStoreDelete,
  mockClaimKey,
  mockReleaseKey,
  leases,
} = vi.hoisted(() => ({
  mockFindWithIntegrationsById: vi.fn(),
  mockInvalidateCacheKeys: vi.fn(
    async (_key: string): Promise<void> => undefined,
  ),
  mockRefreshProfileSnapshot: vi.fn(async () => undefined),
  mockResolveIntegrationContext: vi.fn(),
  mockRunChannelHandler: vi.fn(),
  failureStore: new Map<string, { value: unknown; ttl: number | undefined }>(),
  mockStoreGet: vi.fn(),
  mockStorePut: vi.fn(),
  mockStoreDelete: vi.fn(async (_key: string): Promise<void> => undefined),
  mockClaimKey: vi.fn(),
  mockReleaseKey: vi.fn(),
  leases: new Map<string, string>(),
  cache: {
    entries: new Map<string, unknown>(),
    puts: [] as { key: string; value: unknown; ttl: number }[],
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  contactInboxService: { refreshProfileSnapshot: mockRefreshProfileSnapshot },
  inboxService: { findWithIntegrationsById: mockFindWithIntegrationsById },
  resolveTenantSettings: vi.fn(),
  resolveWorkspaceAppUrl: vi.fn(),
}))

vi.mock("@chatbotx.io/business/contact-locale", () => ({
  normalizeStoredTimezone: (value: string) => value,
}))

vi.mock("@chatbotx.io/business/system-field", () => ({
  systemFieldService: { create: vi.fn() },
}))

vi.mock("@chatbotx.io/encryption/link-signature", () => ({
  signMeLink: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-instagram", () => ({
  getPostDetails: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-messenger", () => ({
  getPostDetails: vi.fn(),
  getUserInboxLink: vi.fn(),
}))

vi.mock("@chatbotx.io/channel-registry/registry", () => ({
  resolveIntegrationContextFromContactInbox: mockResolveIntegrationContext,
}))

type WithCacheOptions = {
  ttl: number
}

// An in-memory stand-in with the real contract: null is never stored, the
// TTL is recorded per write.
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheKeys: mockInvalidateCacheKeys,
  distributedStore: {
    get: mockStoreGet,
    put: mockStorePut,
    delete: mockStoreDelete,
    claimKey: mockClaimKey,
    releaseKeyIfOwner: mockReleaseKey,
  },
  withCache: vi.fn(
    async (
      key: string,
      resolve: () => Promise<unknown>,
      options: WithCacheOptions,
    ) => {
      if (cache.entries.has(key)) {
        return cache.entries.get(key)
      }
      const value = await resolve()
      if (value === null || value === undefined) {
        return value
      }
      cache.entries.set(key, value)
      cache.puts.push({
        key,
        value,
        ttl: options.ttl,
      })
      return value
    },
  ),
}))

const {
  getStoredContactInboxProfileSnapshots,
  refreshContactProfileSnapshot,
  resolveContactInboxProfileSnapshots,
} = await import("../src/contact-profile-snapshot")

const buildContactInbox = (channel: string, id = "contact-inbox-1") =>
  ({
    id,
    channel,
    inboxId: "inbox-1",
    sourceId: "source-1",
  }) as ContactInboxModel

const freshSnapshot = {
  followsBusiness: true,
  businessFollowsContact: false,
  accountVerified: false,
  followerCount: 42,
  username: "player",
}

beforeEach(() => {
  vi.clearAllMocks()
  cache.entries.clear()
  cache.puts.length = 0
  failureStore.clear()
  mockStoreGet.mockImplementation(async (key: string) =>
    failureStore.has(key) ? failureStore.get(key)?.value : null,
  )
  mockStorePut.mockImplementation(
    (key: string, value: unknown, ttl?: number) => {
      failureStore.set(key, { value, ttl })
      return Promise.resolve()
    },
  )
  leases.clear()
  // SET NX semantics: only the first claimant of a free key wins.
  mockClaimKey.mockImplementation((key: string, owner: string) => {
    if (leases.has(key)) {
      return Promise.resolve(false)
    }
    leases.set(key, owner)
    return Promise.resolve(true)
  })
  mockReleaseKey.mockImplementation((key: string, owner: string) => {
    const held = leases.get(key) === owner
    if (held) {
      leases.delete(key)
    }
    return Promise.resolve(held)
  })
  mockFindWithIntegrationsById.mockResolvedValue({
    id: "inbox-1",
    workspaceId: "workspace-1",
    integrationInstagram: { id: "integration-1" },
  })
  mockRunChannelHandler.mockResolvedValue(freshSnapshot)
  mockResolveIntegrationContext.mockResolvedValue({
    integration: { runChannelHandler: mockRunChannelHandler },
    integrationRow: { id: "integration-1" },
    ctx: {},
  })
})

afterEach(() => {
  vi.useRealTimers()
})

test("drops the cached snapshot, fetches live and persists it", async () => {
  await refreshContactProfileSnapshot({
    contactInbox: buildContactInbox("instagram"),
    workspaceId: "workspace-1",
  })

  expect(mockInvalidateCacheKeys).toHaveBeenCalledWith(
    "profile-snapshot:contact-inbox-1",
  )
  expect(mockStoreDelete).toHaveBeenCalledWith(
    "profile-snapshot-failed:contact-inbox-1",
  )
  expect(mockRunChannelHandler).toHaveBeenCalledWith(
    "contact",
    "getProfileSnapshot",
    { ctx: {}, data: { sourceId: "source-1" } },
  )
  const [invalidateOrder] = mockInvalidateCacheKeys.mock.invocationCallOrder
  const [fetchOrder] = mockRunChannelHandler.mock.invocationCallOrder
  expect(invalidateOrder).toBeLessThan(fetchOrder as number)
  expect(mockRefreshProfileSnapshot).toHaveBeenCalledWith({
    contactInboxId: "contact-inbox-1",
    inboxId: "inbox-1",
    snapshot: freshSnapshot,
  })
})

test("skips channels without a profile snapshot", async () => {
  await refreshContactProfileSnapshot({
    contactInbox: buildContactInbox("messenger"),
    workspaceId: "workspace-1",
  })

  expect(mockInvalidateCacheKeys).not.toHaveBeenCalled()
  expect(mockRunChannelHandler).not.toHaveBeenCalled()
  expect(mockRefreshProfileSnapshot).not.toHaveBeenCalled()
})

test("never throws when the live fetch fails", async () => {
  mockRunChannelHandler.mockRejectedValue(new Error("rate limited"))

  await expect(
    refreshContactProfileSnapshot({
      contactInbox: buildContactInbox("instagram"),
      workspaceId: "workspace-1",
    }),
  ).resolves.toBeUndefined()
  expect(mockRefreshProfileSnapshot).not.toHaveBeenCalled()
})

test("still fetches live when the cache invalidation fails", async () => {
  mockInvalidateCacheKeys.mockRejectedValueOnce(new Error("redis down"))
  mockStoreDelete.mockRejectedValueOnce(new Error("redis down"))

  await refreshContactProfileSnapshot({
    contactInbox: buildContactInbox("instagram"),
    workspaceId: "workspace-1",
  })

  expect(mockRefreshProfileSnapshot).toHaveBeenCalledTimes(1)
})

test("never throws when the integration cannot be resolved", async () => {
  mockResolveIntegrationContext.mockRejectedValueOnce(new Error("no auth"))

  await expect(
    refreshContactProfileSnapshot({
      contactInbox: buildContactInbox("instagram"),
      workspaceId: "workspace-1",
    }),
  ).resolves.toBeUndefined()
  expect(mockRefreshProfileSnapshot).not.toHaveBeenCalled()
})

test("caches the fresh snapshot for 300 s, untagged, without an inbox lookup", async () => {
  await refreshContactProfileSnapshot({
    contactInbox: buildContactInbox("instagram"),
    workspaceId: "workspace-1",
  })

  expect(cache.puts).toEqual([
    {
      key: "profile-snapshot:contact-inbox-1",
      value: freshSnapshot,
      ttl: 300,
    },
  ])
  expect(mockFindWithIntegrationsById).not.toHaveBeenCalled()
})

describe("resolveContactInboxProfileSnapshots", () => {
  const storedInstagramInbox = {
    ...buildContactInbox("instagram"),
    followsBusiness: false,
    businessFollowsContact: null,
    accountVerified: null,
    followerCount: 10,
    sourceUsername: "stored-handle",
  } as ContactInboxModel

  const resolve = (contactInboxes: ContactInboxModel[], timeoutMs = 3000) =>
    resolveContactInboxProfileSnapshots({
      contactInboxes,
      workspaceId: "workspace-1",
      timeoutMs,
    })

  test("a live answer wins as a whole, its nulls included", async () => {
    mockRunChannelHandler.mockResolvedValue({
      ...freshSnapshot,
      followerCount: null,
    })

    const [profile] = await resolve([storedInstagramInbox])

    expect(profile).toEqual({
      ...freshSnapshot,
      followerCount: null,
      contactInboxId: "contact-inbox-1",
    })
    expect(mockRefreshProfileSnapshot).toHaveBeenCalledTimes(1)
  })

  test("a failed live fetch falls back to the stored columns", async () => {
    mockRunChannelHandler.mockRejectedValue(new Error("rate limited"))

    const [profile] = await resolve([storedInstagramInbox])

    expect(profile).toMatchObject({
      followsBusiness: false,
      followerCount: 10,
      contactInboxId: "contact-inbox-1",
    })
    expect(mockRefreshProfileSnapshot).not.toHaveBeenCalled()
  })

  test("a failed integration lookup falls back to the stored columns", async () => {
    mockResolveIntegrationContext.mockRejectedValueOnce(new Error("no auth"))

    const [profile] = await resolve([storedInstagramInbox])

    expect(profile).toMatchObject({ followerCount: 10 })
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
  })

  test("caches the live snapshot for 300 s", async () => {
    await resolve([storedInstagramInbox])

    expect(cache.puts).toEqual([
      {
        key: "profile-snapshot:contact-inbox-1",
        value: freshSnapshot,
        ttl: 300,
      },
    ])
  })

  test("a failed fetch is remembered for 60 s under its own key and the next read uses the stored columns without calling the channel", async () => {
    mockRunChannelHandler.mockRejectedValue(new Error("rate limited"))

    const [first] = await resolve([storedInstagramInbox])
    const [second] = await resolve([storedInstagramInbox])

    // The snapshot key never holds the failure, so older servers reading it
    // during a rolling deploy only ever see a real snapshot.
    expect(cache.puts).toHaveLength(0)
    expect(failureStore.get("profile-snapshot-failed:contact-inbox-1")).toEqual(
      { value: true, ttl: 60 },
    )
    expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
    expect(first).toMatchObject({ followerCount: 10 })
    expect(second).toMatchObject({ followerCount: 10 })
  })

  test("a Redis failure on the failure marker never breaks the read", async () => {
    mockStoreGet.mockRejectedValue(new Error("redis down"))
    mockStorePut.mockRejectedValue(new Error("redis down"))

    const [live] = await resolve([storedInstagramInbox])
    expect(live).toMatchObject({ followerCount: 42 })

    cache.entries.clear()
    mockRunChannelHandler.mockRejectedValue(new Error("rate limited"))
    const [stored] = await resolve([storedInstagramInbox])
    expect(stored).toMatchObject({ followerCount: 10 })
  })

  test("a warm cache needs neither the channel nor an inbox lookup", async () => {
    await resolve([storedInstagramInbox])
    mockResolveIntegrationContext.mockClear()
    mockRunChannelHandler.mockClear()

    const [profile] = await resolve([storedInstagramInbox])

    expect(profile).toMatchObject({ followerCount: 42 })
    expect(mockResolveIntegrationContext).not.toHaveBeenCalled()
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
    expect(mockFindWithIntegrationsById).not.toHaveBeenCalled()
  })

  test("refresh forces a fresh fetch past a remembered failure", async () => {
    mockRunChannelHandler.mockRejectedValueOnce(new Error("rate limited"))
    await resolve([storedInstagramInbox])
    mockInvalidateCacheKeys.mockImplementationOnce((key: string) => {
      cache.entries.delete(key)
      return Promise.resolve()
    })
    mockStoreDelete.mockImplementationOnce((key: string) => {
      failureStore.delete(key)
      return Promise.resolve()
    })

    await refreshContactProfileSnapshot({
      contactInbox: storedInstagramInbox,
      workspaceId: "workspace-1",
    })

    expect(mockInvalidateCacheKeys).toHaveBeenCalledWith(
      "profile-snapshot:contact-inbox-1",
    )
    expect(mockStoreDelete).toHaveBeenCalledWith(
      "profile-snapshot-failed:contact-inbox-1",
    )
    expect(mockRunChannelHandler).toHaveBeenCalledTimes(2)
    expect(mockRefreshProfileSnapshot).toHaveBeenCalledTimes(1)
  })

  describe("fetch lease", () => {
    const LEASE_KEY = "profile-snapshot-lease:contact-inbox-1"

    test("simultaneous misses call the channel once; the others use the stored columns", async () => {
      let finish: (snapshot: typeof freshSnapshot) => void = () => undefined
      mockRunChannelHandler.mockImplementation(
        () =>
          new Promise((resolveLater) => {
            finish = resolveLater
          }),
      )

      const reads = Promise.all(
        Array.from({ length: 20 }, () => resolve([storedInstagramInbox])),
      )
      await vi.waitFor(() => {
        expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
      })
      finish(freshSnapshot)
      const results = await reads

      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
      expect(mockRefreshProfileSnapshot).toHaveBeenCalledTimes(1)
      const followerCounts = results.map(([profile]) => profile?.followerCount)
      expect(followerCounts.filter((count) => count === 42)).toHaveLength(1)
      expect(followerCounts.filter((count) => count === 10)).toHaveLength(19)
    })

    test("is claimed once for 60 s and never released, so it only expires", async () => {
      await resolve([storedInstagramInbox])

      expect(mockClaimKey).toHaveBeenCalledTimes(1)
      expect(mockClaimKey).toHaveBeenCalledWith(
        LEASE_KEY,
        expect.any(String),
        60,
      )
      expect(mockReleaseKey).not.toHaveBeenCalled()
    })

    test("a reader after the winner's cache write gets the cached value without claiming", async () => {
      await resolve([storedInstagramInbox])
      mockClaimKey.mockClear()

      const [profile] = await resolve([storedInstagramInbox])

      expect(profile).toMatchObject({ followerCount: 42 })
      expect(mockClaimKey).not.toHaveBeenCalled()
      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
    })

    test("a lease store error still lets the fetch run", async () => {
      mockClaimKey.mockRejectedValue(new Error("redis down"))

      const [profile] = await resolve([storedInstagramInbox])

      expect(profile).toMatchObject({ followerCount: 42 })
      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
    })

    test("a forced refresh never touches the lease and fetches live", async () => {
      leases.set(LEASE_KEY, "someone-else")

      await refreshContactProfileSnapshot({
        contactInbox: storedInstagramInbox,
        workspaceId: "workspace-1",
      })

      expect(mockRunChannelHandler).toHaveBeenCalledTimes(1)
      expect(mockClaimKey).not.toHaveBeenCalled()
      expect(mockReleaseKey).not.toHaveBeenCalled()
      expect(leases.get(LEASE_KEY)).toBe("someone-else")
    })
  })

  test("a fetch that outlives the timeout still writes through and leaves no timer behind", async () => {
    vi.useFakeTimers()
    mockRunChannelHandler.mockImplementation(
      () =>
        new Promise((resolveLater) =>
          setTimeout(() => resolveLater(freshSnapshot), 200),
        ),
    )

    const pending = resolve([storedInstagramInbox], 50)
    await vi.advanceTimersByTimeAsync(50)
    const [profile] = await pending
    expect(profile).toMatchObject({ followerCount: 10 })
    expect(cache.puts).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(200)

    expect(mockRefreshProfileSnapshot).toHaveBeenCalledTimes(1)
    expect(cache.puts).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  test("a mixed list keeps its order and drops the channels without profile facts", async () => {
    const first = buildContactInbox("instagram", "ig-1")
    const second = buildContactInbox("instagram", "ig-2")
    mockRunChannelHandler
      .mockResolvedValueOnce({ ...freshSnapshot, followerCount: 1 })
      .mockResolvedValueOnce({ ...freshSnapshot, followerCount: 2 })

    const profiles = await resolve([
      first,
      buildContactInbox("messenger", "msg-1"),
      second,
    ])

    expect(profiles.map((profile) => profile.contactInboxId)).toEqual([
      "ig-1",
      "ig-2",
    ])
    expect(profiles.map((profile) => profile.followerCount)).toEqual([1, 2])
  })

  test("contact inboxes on channels without profile facts are skipped untouched", async () => {
    const profiles = await resolve([buildContactInbox("messenger")])

    expect(profiles).toEqual([])
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
  })

  test("a contact inbox with nothing known, live or stored, is left out", async () => {
    mockRunChannelHandler.mockRejectedValue(new Error("rate limited"))

    const profiles = await resolve([buildContactInbox("instagram")])

    expect(profiles).toEqual([])
  })
})

describe("getStoredContactInboxProfileSnapshots", () => {
  test("reads the stored columns of profile channels only, never the channel", () => {
    const profiles = getStoredContactInboxProfileSnapshots([
      {
        ...buildContactInbox("instagram", "ig-1"),
        followsBusiness: true,
        followerCount: 7,
      } as ContactInboxModel,
      buildContactInbox("instagram", "ig-empty"),
      buildContactInbox("messenger", "msg-1"),
    ])

    expect(profiles).toEqual([
      {
        contactInboxId: "ig-1",
        followsBusiness: true,
        businessFollowsContact: null,
        accountVerified: null,
        followerCount: 7,
        username: null,
      },
    ])
    expect(mockRunChannelHandler).not.toHaveBeenCalled()
  })
})
