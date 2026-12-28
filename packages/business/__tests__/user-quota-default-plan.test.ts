import { beforeEach, describe, expect, test, vi } from "vitest"

const DEFAULT_PLAN_ENTITLEMENT_KEY = "entitlements:default-plan"

const findFirstQuota = vi.fn(async () => null as unknown)
const findFirstUser = vi.fn(async () => null as unknown)
const findFirstWorkspace = vi.fn(async () => undefined as unknown)
vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      userQuotaModel: { findFirst: findFirstQuota },
      userModel: { findFirst: findFirstUser },
      workspaceModel: { findFirst: findFirstWorkspace },
    },
  },
  eq: vi.fn(),
  sql: vi.fn(),
}))
vi.mock("@chatbotx.io/database/schema", () => ({
  userQuotaModel: {},
  ROOT_TENANT_ID: "1",
}))

const storeGet = vi.fn(async (_key: string) => null as unknown)
const distributedStore = {
  get: storeGet,
  put: vi.fn(async () => undefined),
  delete: vi.fn(async () => undefined),
}
const cacheConnections = {
  useExisting: vi.fn(async () => ({
    hget: vi.fn(async () => null),
    hsetnx: vi.fn(async () => 1),
    hincrby: vi.fn(async () => 1),
  })),
}
vi.mock("@chatbotx.io/redis", () => ({
  distributedStore,
  cacheConnections,
  invalidateCacheByTags: vi.fn(async () => undefined),
}))

const isBillingEnabled = vi.fn(async () => true)
vi.mock("../src/user/entitlements", () => ({ isBillingEnabled }))

const { userQuotaService } = await import("../src/user-quota/service")

const USER = "user-1"

/** Default-plan snapshot the enterprise billing layer publishes to Redis. */
const snapshot = {
  channelsLimit: 2,
  contactsLimit: 1000,
  macLimit: 100,
  planName: "Free",
  aiResale: true,
  saasMode: false,
  ssoSaml: false,
  teamMembersLimit: 1,
  trialDays: 0,
  whiteLabel: false,
  workspacesLimit: 1,
}

/**
 * Route `distributedStore.get` by key: the row cache returns `cached`, the
 * default-plan key returns `plan`. Mirrors the two reads `getForUser` makes.
 */
const stubStore = (cached: unknown, plan: unknown) => {
  storeGet.mockImplementation(async (key: string) =>
    key === DEFAULT_PLAN_ENTITLEMENT_KEY ? plan : cached,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  storeGet.mockResolvedValue(null)
  findFirstQuota.mockResolvedValue(null)
  // Default: user not found → tenantId null → resolves the global platform key.
  findFirstUser.mockResolvedValue(null)
  // The default-plan overlay only applies on a billing deployment.
  isBillingEnabled.mockResolvedValue(true)
})

describe("reseller AI configuration", () => {
  test.each([
    ["active", true, null, true],
    ["active", false, null, false],
    ["trial", true, new Date("2099-01-01"), true],
    ["trial", true, new Date("2000-01-01"), false],
    ["past_due", true, null, false],
    ["expired", true, null, false],
    [null, true, null, false],
  ] as const)("checks the published quota %s, aiResale %s, end %s", async (planStatus, aiResale, periodEnd, allowed) => {
    findFirstQuota.mockResolvedValue({ planStatus, aiResale, periodEnd })
    expect(await userQuotaService.canConfigureResellerAi(USER)).toBe(allowed)
    expect(findFirstQuota).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: USER } }),
    )
  })

  test("a missing quota cannot grant configuration access from cache", async () => {
    stubStore({ aiResale: true, planStatus: "active" }, snapshot)
    expect(await userQuotaService.canConfigureResellerAi(USER)).toBe(false)
  })
})

describe("own AI key blocking", () => {
  test.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])("a default plan publishing %s overlays %s", async (published, blocked) => {
    stubStore(null, { ...snapshot, ownAiKeysBlocked: published })
    const quota = await userQuotaService.getForUser(USER)
    expect(quota?.ownAiKeysBlocked).toBe(blocked)
  })

  test("a row that blocks stays blocked when the default plan does not", async () => {
    // A null `planStatus` (never synced) is what makes the overlay run.
    findFirstQuota.mockResolvedValue({
      ownAiKeysBlocked: true,
      planStatus: null,
    })
    stubStore(null, { ...snapshot, ownAiKeysBlocked: false })
    const quota = await userQuotaService.getForUser(USER)
    expect(quota?.planName).toBe(snapshot.planName)
    expect(quota?.ownAiKeysBlocked).toBe(true)
  })

  test.each([
    [true, true],
    [false, false],
  ])("a blocking row with billing on: %s, blocked: %s", async (billing, blocked) => {
    isBillingEnabled.mockResolvedValue(billing)
    findFirstQuota.mockResolvedValue({ ownAiKeysBlocked: true })
    expect(await userQuotaService.isOwnAiKeyBlocked(USER)).toBe(blocked)
  })

  test("an unknown workspace is not blocked", async () => {
    findFirstWorkspace.mockResolvedValue(undefined)
    findFirstQuota.mockResolvedValue({ ownAiKeysBlocked: true })
    expect(await userQuotaService.isOwnAiKeyBlockedInWorkspace("none")).toBe(
      false,
    )
  })
})

describe("userQuotaService default-plan overlay (macLimit)", () => {
  test("an older snapshot without monthlyBotMessagesLimit remains unlimited", async () => {
    findFirstQuota.mockResolvedValue(null)
    stubStore(null, snapshot)

    const quota = await userQuotaService.getForUser(USER)

    expect(quota?.monthlyBotMessagesLimit).toBeNull()
  })

  test("free-tier user (no row) inherits macLimit from the snapshot", async () => {
    findFirstQuota.mockResolvedValue(null)
    stubStore(null, snapshot)

    const quota = await userQuotaService.getForUser(USER)

    expect(quota?.macLimit).toBe(100)
    expect(quota?.contactsLimit).toBe(1000)
    // The fallback row never grants AI resale; only enterprise publishes it.
    expect(quota?.aiResale).toBe(false)
    expect(quota?.monthlyAiCreditsLimit).toBe(0)
    expect(quota?.monthlyAiCreditsUsed).toBe(0)
    expect(quota?.aiCreditPlanGranted).toBe(0)
  })

  test("usage-only row (planStatus null) inherits macLimit from the snapshot", async () => {
    findFirstQuota.mockResolvedValue({
      id: "q1",
      userId: USER,
      contactsLimit: null,
      contactsUsed: 5,
      workspacesLimit: null,
      workspacesUsed: 0,
      channelsLimit: null,
      channelsUsed: 0,
      teamMembersLimit: null,
      teamMembersUsed: 0,
      macLimit: null,
      macUsed: 3,
      whiteLabel: false,
      ssoSaml: false,
      saasMode: false,
      planName: null,
      planStatus: null,
      periodStart: null,
      periodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      syncedAt: new Date(),
    })
    stubStore(null, snapshot)

    const quota = await userQuotaService.getForUser(USER)

    expect(quota?.macLimit).toBe(100)
    expect(quota?.macUsed).toBe(3)
  })

  test("an explicit stored macLimit is preserved over the snapshot", async () => {
    findFirstQuota.mockResolvedValue({
      id: "q1",
      userId: USER,
      contactsLimit: null,
      contactsUsed: 0,
      workspacesLimit: null,
      workspacesUsed: 0,
      channelsLimit: null,
      channelsUsed: 0,
      teamMembersLimit: null,
      teamMembersUsed: 0,
      macLimit: 5000,
      macUsed: 0,
      whiteLabel: false,
      ssoSaml: false,
      saasMode: false,
      planName: null,
      planStatus: null,
      periodStart: null,
      periodEnd: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      syncedAt: new Date(),
    })
    stubStore(null, snapshot)

    const quota = await userQuotaService.getForUser(USER)

    expect(quota?.macLimit).toBe(5000)
  })

  test("no published snapshot leaves macLimit null (OSS unlimited)", async () => {
    findFirstQuota.mockResolvedValue(null)
    stubStore(null, null)

    const quota = await userQuotaService.getForUser(USER)

    expect(quota).toBeNull()
  })
})

describe("userQuotaService per-tenant default-plan resolution", () => {
  const TENANT = "42"
  const TENANT_KEY = `${DEFAULT_PLAN_ENTITLEMENT_KEY}:${TENANT}`
  /** Reseller's own default — distinct macLimit so we can tell which key won. */
  const resellerSnapshot = {
    ...snapshot,
    planName: "Reseller Free",
    macLimit: 999,
  }

  /** Route the row cache, the global default key, and the per-tenant key. */
  const routeStore = (opts: { global: unknown; tenant?: unknown }) => {
    storeGet.mockImplementation((key: string) => {
      if (key === TENANT_KEY) {
        return Promise.resolve(opts.tenant ?? null)
      }
      if (key === DEFAULT_PLAN_ENTITLEMENT_KEY) {
        return Promise.resolve(opts.global)
      }
      return Promise.resolve(null) // row cache miss
    })
  }

  test("sub-account prefers its reseller per-tenant snapshot over the global default", async () => {
    findFirstQuota.mockResolvedValue(null)
    findFirstUser.mockResolvedValue({ tenantId: TENANT })
    routeStore({ global: snapshot, tenant: resellerSnapshot })

    const quota = await userQuotaService.getForUser(USER)

    expect(quota?.macLimit).toBe(999)
    expect(quota?.planName).toBe("Reseller Free")
  })

  test("sub-account with no reseller default does not read the global default", async () => {
    findFirstQuota.mockResolvedValue(null)
    findFirstUser.mockResolvedValue({ tenantId: TENANT })
    routeStore({ global: snapshot, tenant: null })

    const quota = await userQuotaService.getForUser(USER)

    expect(quota).toBeNull()
    expect(storeGet).not.toHaveBeenCalledWith(DEFAULT_PLAN_ENTITLEMENT_KEY)
  })

  test("root-tenant user reads the global default and ignores any tenant key", async () => {
    findFirstQuota.mockResolvedValue(null)
    findFirstUser.mockResolvedValue({ tenantId: "1" })
    routeStore({ global: snapshot, tenant: resellerSnapshot })

    const quota = await userQuotaService.getForUser(USER)

    expect(quota?.macLimit).toBe(100)
    expect(quota?.planName).toBe("Free")
  })
})

describe("userQuotaService default-plan overlay and billing", () => {
  test("an enterprise deployment with billing overlays the snapshot", async () => {
    isBillingEnabled.mockResolvedValue(true)
    stubStore(null, snapshot)

    const quota = await userQuotaService.getForUser(USER)

    expect(quota?.macLimit).toBe(100)
  })

  test("without billing (community, or enterprise without the feature) the snapshot is never read", async () => {
    isBillingEnabled.mockResolvedValue(false)
    stubStore(null, snapshot)

    const quota = await userQuotaService.getForUser(USER)

    expect(quota).toBeNull()
    expect(storeGet).not.toHaveBeenCalledWith(DEFAULT_PLAN_ENTITLEMENT_KEY)
  })
})

describe("hasTenantDefaultPlan", () => {
  test("true when the tenant snapshot exists, false when absent", async () => {
    storeGet.mockImplementation(async (key: string) =>
      key === `${DEFAULT_PLAN_ENTITLEMENT_KEY}:42` ? snapshot : null,
    )
    await expect(userQuotaService.hasTenantDefaultPlan("42")).resolves.toBe(
      true,
    )
    await expect(userQuotaService.hasTenantDefaultPlan("43")).resolves.toBe(
      false,
    )
  })

  test("lets a store error propagate", async () => {
    storeGet.mockRejectedValue(new Error("redis down"))
    await expect(userQuotaService.hasTenantDefaultPlan("42")).rejects.toThrow(
      "redis down",
    )
  })
})
