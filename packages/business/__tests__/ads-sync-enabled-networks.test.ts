import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

/** Credential rows by owner id; `null` holds the platform's. */
type Row = { id: string; usePlatformCredential: boolean }

const state = vi.hoisted(() => ({
  syncEnabled: true,
  ownerByWorkspace: new Map<string, string>(),
  rows: new Map<string | null, Map<string, Row>>(),
  cache: new Map<string, { value: unknown; ttlSeconds: number }>(),
  keysByTag: new Map<string, Set<string>>(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  // The real `withCache` contract: null and undefined are never stored, `false` is.
  withCache: async <T>(
    key: string,
    load: () => Promise<T>,
    options?: {
      ttl?: number
      ttlFor?: (value: T) => number | undefined
      tags?: string[]
    },
  ): Promise<T> => {
    const hit = state.cache.get(key)
    if (hit) {
      return hit.value as T
    }
    const value = await load()
    if (value === null || value === undefined) {
      return value
    }
    const ttlSeconds = options?.ttlFor?.(value) ?? options?.ttl ?? 86_400
    state.cache.set(key, { value, ttlSeconds })
    for (const tag of options?.tags ?? []) {
      const keys = state.keysByTag.get(tag) ?? new Set<string>()
      keys.add(key)
      state.keysByTag.set(tag, keys)
    }
    return value
  },
  invalidateCacheByTags: (tags: string[]): Promise<void> => {
    for (const tag of tags) {
      for (const key of state.keysByTag.get(tag) ?? []) {
        state.cache.delete(key)
      }
      state.keysByTag.delete(tag)
    }
    return Promise.resolve()
  },
}))
vi.mock("@chatbotx.io/database/client", () => {
  const chain = {
    values: () => chain,
    onConflictDoUpdate: () => chain,
    returning: () => Promise.resolve([{ id: "cred-1" }]),
    where: () => Promise.resolve(),
  }
  return {
    db: { insert: () => chain, delete: () => chain },
    and: vi.fn(),
    asc: vi.fn(),
    eq: vi.fn(),
    inArray: vi.fn(),
    isNotNull: vi.fn(),
    isNull: vi.fn(),
    sql: vi.fn(),
  }
})
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { encryptObject: async () => "encrypted" },
}))
vi.mock("../src/ads-sync/keys", () => ({
  isAdsSyncEnabled: () => state.syncEnabled,
}))
vi.mock("../src/google-ads/owner", () => ({
  resolveCredentialOwnerIdForWorkspace: async (workspaceId: string) =>
    state.ownerByWorkspace.get(workspaceId) ?? "root-owner",
}))
vi.mock("../src/ads-sync/adapters", () => ({
  ADS_INVENTORY_ADAPTERS: {
    meta: { credentialType: "messenger" },
    google: { credentialType: "googleAds" },
    tiktok: { credentialType: "tiktokAds" },
  },
}))

const { platformCredentialService } = await import(
  "../src/platform-credential/service"
)
const {
  isNetworkSyncEnabledForWorkspace,
  listEnabledNetworksForWorkspace,
  resolveSyncCredentials,
} = await import("../src/ads-sync/enabled-networks")

const rowOf = (ownerId: string | null, type: string) =>
  state.rows.get(ownerId)?.get(type)
const putRow = (ownerId: string | null, type: string, row: Row) => {
  const byType = state.rows.get(ownerId) ?? new Map<string, Row>()
  byType.set(type, row)
  state.rows.set(ownerId, byType)
}
const deleteRow = (ownerId: string | null, type: string) => {
  state.rows.get(ownerId)?.delete(type)
}

let findForUser: ReturnType<typeof vi.spyOn>
let findPlatform: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  state.syncEnabled = true
  state.ownerByWorkspace = new Map([
    ["tenant-ws", "tenant-owner"],
    ["root-ws", "root-owner"],
  ])
  state.rows = new Map()
  state.cache = new Map()
  state.keysByTag = new Map()
  findForUser = vi
    .spyOn(platformCredentialService, "findForUser")
    .mockImplementation(
      async ({ userId, type }) => rowOf(userId, type) as never,
    )
  findPlatform = vi
    .spyOn(platformCredentialService, "findPlatform")
    .mockImplementation(async ({ type }) => rowOf(null, type) as never)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("networks a workspace syncs", () => {
  test("a tenant's own credential enables that tenant's workspaces only", async () => {
    putRow("tenant-owner", "googleAds", {
      id: "own",
      usePlatformCredential: false,
    })
    expect(await listEnabledNetworksForWorkspace("tenant-ws")).toEqual([
      "google",
    ])
    expect(await listEnabledNetworksForWorkspace("root-ws")).toEqual([])
  })

  test("removing the platform credential stops the platform's workspaces but keeps a tenant with its own one working", async () => {
    putRow(null, "messenger", { id: "plat", usePlatformCredential: false })
    putRow("tenant-owner", "messenger", {
      id: "own",
      usePlatformCredential: false,
    })
    expect(await isNetworkSyncEnabledForWorkspace("root-ws", "meta")).toBe(true)
    deleteRow(null, "messenger")
    await platformCredentialService.removePlatform({ type: "messenger" })
    expect(await isNetworkSyncEnabledForWorkspace("root-ws", "meta")).toBe(
      false,
    )
    expect(await isNetworkSyncEnabledForWorkspace("tenant-ws", "meta")).toBe(
      true,
    )
  })

  test("an owner whose row delegates to the platform follows the platform credential", async () => {
    putRow("tenant-owner", "tiktokAds", {
      id: "own",
      usePlatformCredential: true,
    })
    expect(await isNetworkSyncEnabledForWorkspace("tenant-ws", "tiktok")).toBe(
      false,
    )
    putRow(null, "tiktokAds", { id: "plat", usePlatformCredential: false })
    await platformCredentialService.upsertPlatform({
      type: "tiktokAds",
      config: {
        appId: "app",
        secret: "secret",
        authorizationUrl: "https://business-api.tiktok.com/portal/auth",
      },
    })
    expect(await isNetworkSyncEnabledForWorkspace("tenant-ws", "tiktok")).toBe(
      true,
    )
  })

  test("each network carries the credential row the workspace reads with: its owner's own one, else the platform's", async () => {
    putRow(null, "messenger", { id: "plat", usePlatformCredential: false })
    putRow("tenant-owner", "messenger", {
      id: "own",
      usePlatformCredential: false,
    })
    expect(await resolveSyncCredentials("tenant-ws")).toEqual(
      new Map([["meta", "own"]]),
    )
    expect(await resolveSyncCredentials("root-ws")).toEqual(
      new Map([["meta", "plat"]]),
    )
  })

  test("the kill switch set to false stops every network, configured or not", async () => {
    putRow(null, "messenger", { id: "plat", usePlatformCredential: false })
    expect(await listEnabledNetworksForWorkspace("root-ws")).toEqual(["meta"])
    state.syncEnabled = false
    expect(await listEnabledNetworksForWorkspace("root-ws")).toEqual([])
  })
})

describe("cached credential presence", () => {
  test("repeated checks read storage once, a missing credential included, and keep it only briefly", async () => {
    putRow(null, "messenger", { id: "plat", usePlatformCredential: false })
    for (let poll = 0; poll < 5; poll += 1) {
      await listEnabledNetworksForWorkspace("root-ws")
    }
    // One read per network on the first poll, none after.
    expect(findForUser).toHaveBeenCalledTimes(3)
    expect(findPlatform).toHaveBeenCalledTimes(3)
    expect(state.cache.get("cred:eff:root-owner:messenger")).toEqual({
      value: { credentialId: "plat" },
      ttlSeconds: 3600,
    })
    expect(state.cache.get("cred:eff:root-owner:googleAds")).toEqual({
      value: { credentialId: null },
      ttlSeconds: 60,
    })
  })

  test("saving and removing an owner's credential is seen on the next check", async () => {
    expect(await isNetworkSyncEnabledForWorkspace("tenant-ws", "google")).toBe(
      false,
    )
    putRow("tenant-owner", "googleAds", {
      id: "own",
      usePlatformCredential: false,
    })
    await platformCredentialService.upsertForUser({
      userId: "tenant-owner",
      type: "googleAds",
      config: { clientId: "client", clientSecret: "secret" },
    })
    expect(await isNetworkSyncEnabledForWorkspace("tenant-ws", "google")).toBe(
      true,
    )
    deleteRow("tenant-owner", "googleAds")
    await platformCredentialService.removeForUser({
      userId: "tenant-owner",
      type: "googleAds",
    })
    expect(await isNetworkSyncEnabledForWorkspace("tenant-ws", "google")).toBe(
      false,
    )
  })
})
