import { inspect } from "node:util"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const cache = new Map<string, { value: unknown; tags: string[] }>()
  const rows = new Map<string, Record<string, unknown>>()
  const policies = new Map<
    string,
    { model: string; capability: string; deductionMessages: number }[]
  >()
  return {
    cache,
    rows,
    policies,
    env: { PLATFORM_AI_PROVIDERS_ENABLED: true },
    verify: vi.fn(),
    storedModel: vi.fn(),
    platformManaged: vi.fn(),
    audit: vi.fn(),
    admit: vi.fn(),
    decrypt: vi.fn(),
    loggerInfo: vi.fn(),
    loggerWarn: vi.fn(),
    findWorkspace: vi.fn(),
    findTenant: vi.fn(),
    canUseOwn: vi.fn(),
    repo: {
      findForOwner: vi.fn(),
      upsertForOwner: vi.fn(),
      removeForOwner: vi.fn(),
    },
  }
})

vi.mock("../src/keys", () => ({ keys: () => mocks.env }))
vi.mock("../src/ai-platform-credential/stored-model", () => ({
  findStoredAgentModel: mocks.storedModel,
  isPlatformManagedAgent: mocks.platformManaged,
}))
vi.mock("../src/logger", () => ({
  logger: {
    info: mocks.loggerInfo,
    warn: mocks.loggerWarn,
    error: vi.fn(),
    debug: vi.fn(),
  },
}))
vi.mock("../src/integration-ai-provider/verify", () => ({
  verifyAiProviderApiKey: mocks.verify,
}))
vi.mock("../src/decision/connection-service", () => ({
  decisionConnectionService: {},
}))
vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecordSafely: mocks.audit,
  dispatchAuditRecord: vi.fn(),
}))
vi.mock("../src/ai-platform-credential/admission", () => ({
  admitPlatformCall: mocks.admit,
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: mocks.findWorkspace },
}))
vi.mock("../src/enterprise/tenant/service", () => ({
  tenantService: { findById: mocks.findTenant },
}))
vi.mock("../src/platform-credential/can-use-own-credentials", () => ({
  canUseOwnCredentials: mocks.canUseOwn,
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: {
    encryptObject: async (object: unknown, aad: string) => ({
      v: 1,
      iv: "0".repeat(24),
      tag: "0".repeat(32),
      text: Buffer.from(JSON.stringify({ object, aad })).toString("base64"),
    }),
    decryptObject: mocks.decrypt,
  },
}))
vi.mock("@chatbotx.io/redis", () => ({
  withCache: async (
    key: string,
    fn: () => Promise<unknown>,
    options?: { tags?: string[] },
  ) => {
    const hit = mocks.cache.get(key)
    if (hit) {
      return hit.value
    }
    const value = await fn()
    mocks.cache.set(key, { value, tags: options?.tags ?? [] })
    return value
  },
  invalidateCacheByTags: (tags: string[]) => {
    for (const [key, entry] of mocks.cache) {
      if (entry.tags.some((tag) => tags.includes(tag))) {
        mocks.cache.delete(key)
      }
    }
    return Promise.resolve()
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => {
  type Slot = { kind: string; provider: string; userId?: string }
  // Platform rows keep the bare `kind:provider` key; owner rows are prefixed.
  const key = (slot: Slot) =>
    slot.userId
      ? `${slot.userId}:${slot.kind}:${slot.provider}`
      : `${slot.kind}:${slot.provider}`
  const upsert = (values: Slot & Record<string, unknown>) => {
    const existing = mocks.rows.get(key(values))
    mocks.rows.set(key(values), {
      id: existing?.id ?? (values.userId ? "cred-owner-1" : "cred-1"),
      userId: values.userId ?? null,
      createdAt: new Date(),
      updatedAt: new Date(),
      kind: values.kind,
      provider: values.provider,
      enabled: values.enabled,
      secret: values.secret,
    })
    return { id: mocks.rows.get(key(values))?.id as string }
  }
  const byId = (id: string) =>
    [...mocks.rows.values()].find((row) => row.id === id) as
      | Record<string, unknown>
      | undefined
  const remove = (slot: Slot, platform: boolean) => {
    const rowKey = key(platform ? { ...slot, userId: undefined } : slot)
    const row = mocks.rows.get(rowKey)
    mocks.rows.delete(rowKey)
    if (row) {
      // FK cascade
      mocks.policies.delete(row.id as string)
    }
    return row?.id as string | undefined
  }
  return {
    platformAiCredentialRepository: {
      findPlatform: (slot: Slot) => Promise.resolve(mocks.rows.get(key(slot))),
      findForOwner: (slot: Slot) => {
        mocks.repo.findForOwner(slot)
        return Promise.resolve(mocks.rows.get(key(slot)))
      },
      listPlatform: () =>
        Promise.resolve(
          [...mocks.rows.values()].filter((row) => row.userId == null),
        ),
      listForOwner: ({ userId }: { userId: string }) =>
        Promise.resolve(
          [...mocks.rows.values()].filter((row) => row.userId === userId),
        ),
      upsertPlatform: (values: Slot & Record<string, unknown>) =>
        Promise.resolve(upsert({ ...values, userId: undefined })),
      upsertForOwner: (values: Slot & Record<string, unknown>) => {
        mocks.repo.upsertForOwner(values)
        return Promise.resolve(upsert(values))
      },
      saveWithPolicy: (
        values: Slot &
          Record<string, unknown> & {
            rows: {
              model: string
              capability: string
              deductionMessages: number
            }[]
          },
      ) => {
        if (values.userId) {
          mocks.repo.upsertForOwner(values)
        }
        const { id } = upsert(values)
        const previous = mocks.policies.get(id) ?? []
        mocks.policies.set(id, values.rows)
        return Promise.resolve({ id, previous })
      },
      removePlatform: (slot: Slot) => Promise.resolve(remove(slot, true)),
      removeForOwner: (slot: Slot) => {
        mocks.repo.removeForOwner(slot)
        return Promise.resolve(remove(slot, false))
      },
    },
    platformAiModelPolicyRepository: {
      listForCredential: ({ credentialId }: { credentialId: string }) =>
        Promise.resolve([...(mocks.policies.get(credentialId) ?? [])]),
      countByCredentialIds: ({ credentialIds }: { credentialIds: string[] }) =>
        Promise.resolve(
          new Map(
            credentialIds.map((id) => [
              id,
              mocks.policies.get(id)?.length ?? 0,
            ]),
          ),
        ),
      findGateRow: (props: {
        credentialId: string
        model: string
        capability: string
      }) => {
        const credential = byId(props.credentialId)
        if (!credential) {
          return Promise.resolve(undefined)
        }
        const policy = mocks.policies
          .get(props.credentialId)
          ?.find(
            (row) =>
              row.model === props.model && row.capability === props.capability,
          )
        return Promise.resolve({
          enabled: credential.enabled,
          deductionMessages: policy?.deductionMessages ?? null,
        })
      },
    },
  }
})

const { aiPlatformCredentialService } = await import(
  "../src/ai-platform-credential/service"
)

// A throw inside the executor rejects the promise, like the real async decrypt.
const decryptFromFake = (
  encrypted: { text: string },
  schema: { parse: (value: unknown) => unknown },
  aad: string,
) =>
  new Promise((resolve) => {
    const { object, aad: storedAad } = JSON.parse(
      Buffer.from(encrypted.text, "base64").toString(),
    )
    if (storedAad !== aad) {
      throw new Error("bad aad")
    }
    resolve(schema.parse(object))
  })

const seed = async (overrides: Record<string, unknown> = {}) => {
  const { encryptUtils } = await import("@chatbotx.io/encryption")
  mocks.rows.set("agent:openai", {
    id: "cred-1",
    userId: null,
    kind: "agent",
    provider: "openai",
    enabled: true,
    secret: await encryptUtils.encryptObject(
      { apiKey: "sk-platform" },
      "platform-ai:agent:openai",
    ),
    updatedAt: new Date(),
    ...overrides,
  })
}

const resolve = () =>
  aiPlatformCredentialService.resolvePlatformLlmGrant({
    workspaceId: "ws-1",
    provider: "openai",
  })

beforeEach(() => {
  mocks.cache.clear()
  mocks.rows.clear()
  mocks.policies.clear()
  mocks.env.PLATFORM_AI_PROVIDERS_ENABLED = true
  vi.clearAllMocks()
  mocks.decrypt.mockImplementation(decryptFromFake)
  mocks.canUseOwn.mockResolvedValue(true)
  mocks.storedModel.mockResolvedValue(undefined)
  mocks.platformManaged.mockResolvedValue(false)
  mocks.findWorkspace.mockResolvedValue({
    id: "ws-1",
    ownerId: "owner-1",
    tenantId: "1",
    scheduledDeletionAt: null,
    purgeStartedAt: null,
  })
})

describe("resolvePlatformLlmGrant", () => {
  test("grants with the workspace owner and the decrypted key", async () => {
    await seed()
    const result = await resolve()
    expect(result).toEqual({
      ok: true,
      grant: {
        credentialKind: "agent",
        admissionKind: "llm",
        workspaceId: "ws-1",
        ownerId: "owner-1",
        credentialScope: "platform",
        credentialId: "cred-1",
        credentialOwnerId: "owner-1",
        isTenantWorkspace: false,
        provider: "openai",
        apiKey: "sk-platform",
      },
    })
    expect(mocks.admit).not.toHaveBeenCalled()
  })

  test.each([
    [
      "notConfigured (gate off)",
      async () => {
        await seed()
        mocks.env.PLATFORM_AI_PROVIDERS_ENABLED = false
      },
      "notConfigured",
    ],
    ["notConfigured (no row)", () => Promise.resolve(), "notConfigured"],
    ["disabled", () => seed({ enabled: false }), "disabled"],
    [
      "credentialUnreadable",
      () => seed({ secret: { text: "x" } }),
      "credentialUnreadable",
    ],
    [
      "workspaceDeleting (scheduled)",
      async () => {
        await seed()
        mocks.findWorkspace.mockResolvedValue({
          id: "ws-1",
          ownerId: "owner-1",
          tenantId: "1",
          scheduledDeletionAt: new Date(),
          purgeStartedAt: null,
        })
      },
      "workspaceDeleting",
    ],
    [
      "workspaceDeleting (purging)",
      async () => {
        await seed()
        mocks.findWorkspace.mockResolvedValue({
          id: "ws-1",
          ownerId: "owner-1",
          tenantId: "1",
          scheduledDeletionAt: null,
          purgeStartedAt: new Date(),
        })
      },
      "workspaceDeleting",
    ],
  ])("%s", async (_label, arrange, reason) => {
    await arrange()
    await expect(resolve()).resolves.toEqual({ ok: false, reason })
  })

  test("a grant never prints its key, but still hands it to the provider code", async () => {
    await seed()
    const result = await resolve()
    if (!result.ok) {
      throw new Error("expected a grant")
    }
    const { grant } = result

    expect(grant.apiKey).toBe("sk-platform")
    expect(Object.isFrozen(grant)).toBe(true)
    expect(Object.keys(grant)).not.toContain("toJSON")
    for (const printed of [
      JSON.stringify(grant),
      JSON.stringify({ model: { platformGrant: grant } }),
      inspect(grant),
      inspect({ integration: { platformGrant: grant } }, { depth: 5 }),
      `${JSON.stringify([grant])}`,
    ]) {
      expect(printed).not.toContain("sk-platform")
      expect(printed).toContain("[redacted]")
    }
    expect(JSON.parse(JSON.stringify(grant))).toMatchObject({
      credentialKind: "agent",
      provider: "openai",
      workspaceId: "ws-1",
    })
  })

  test("a router grant never prints its key either", async () => {
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    mocks.rows.set("router:typesafe", {
      id: "cred-r",
      userId: null,
      kind: "router",
      provider: "typesafe",
      enabled: true,
      secret: await encryptUtils.encryptObject(
        { apiKey: "ts-key-value" },
        "platform-ai:router:typesafe",
      ),
      updatedAt: new Date(),
    })
    const result = await aiPlatformCredentialService.resolvePlatformRouterGrant(
      {
        workspaceId: "ws-1",
        providerKind: "typesafe",
      },
    )
    if (!result.ok) {
      throw new Error("expected a grant")
    }

    expect(result.grant.apiKey).toBe("ts-key-value")
    expect(JSON.stringify(result.grant)).not.toContain("ts-key-value")
    expect(inspect(result.grant)).not.toContain("ts-key-value")
  })

  test("gate off never decrypts", async () => {
    await seed()
    mocks.env.PLATFORM_AI_PROVIDERS_ENABLED = false
    await resolve()
    expect(mocks.decrypt).not.toHaveBeenCalled()
    expect(mocks.findWorkspace).not.toHaveBeenCalled()
  })

  test("a credential change between two calls blocks the next one", async () => {
    await seed()
    await expect(resolve()).resolves.toMatchObject({ ok: true })

    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      input: {
        enabled: false,
        rows: [],
      },
      actor: { userId: "admin" },
    })
    await expect(resolve()).resolves.toEqual({ ok: false, reason: "disabled" })

    // `enabled` is read from the fresh row, so a direct re-enable applies too.
    await seed()
    await expect(resolve()).resolves.toMatchObject({ ok: true })
    await aiPlatformCredentialService.removeProvider({
      provider: "openai",
      actor: { userId: "admin" },
    })
    await expect(resolve()).resolves.toEqual({
      ok: false,
      reason: "notConfigured",
    })
  })

  test("reads the workspace only through workspaceService.find", async () => {
    await seed()
    await resolve()
    await resolve()
    expect(mocks.findWorkspace).toHaveBeenCalledTimes(2)
    expect(mocks.findWorkspace).toHaveBeenCalledWith({ where: { id: "ws-1" } })

    mocks.findWorkspace.mockResolvedValue({
      id: "ws-1",
      ownerId: "owner-1",
      tenantId: "1",
      scheduledDeletionAt: new Date(),
      purgeStartedAt: null,
    })
    await expect(resolve()).resolves.toEqual({
      ok: false,
      reason: "workspaceDeleting",
    })
  })

  test("an unreadable credential logs the slot and reason only", async () => {
    await seed({ secret: { text: "x" } })
    await resolve()
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        credentialKind: "agent",
        provider: "openai",
        credentialScope: "platform",
        credentialOwnerId: "owner-1",
        isTenantWorkspace: false,
        reason: "credentialUnreadable",
      },
      expect.any(String),
    )
    expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain(
      "sk-platform",
    )
  })

  test("router grants carry providerKind", async () => {
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    mocks.rows.set("router:typesafe", {
      id: "cred-r",
      userId: null,
      kind: "router",
      provider: "typesafe",
      enabled: true,
      secret: await encryptUtils.encryptObject(
        { apiKey: "ts-key" },
        "platform-ai:router:typesafe",
      ),
      updatedAt: new Date(),
    })
    await expect(
      aiPlatformCredentialService.resolvePlatformRouterGrant({
        workspaceId: "ws-1",
        providerKind: "typesafe",
      }),
    ).resolves.toMatchObject({
      ok: true,
      grant: {
        credentialKind: "router",
        admissionKind: "router",
        providerKind: "typesafe",
        ownerId: "owner-1",
        credentialScope: "platform",
        credentialId: "cred-r",
        credentialOwnerId: "owner-1",
        isTenantWorkspace: false,
      },
    })
  })
})

// ─── Reseller (owner-scope) keys ──────────────────────────────────────────────

const RESELLER = "reseller-1"
const SUB_OWNER = "sub-owner-1"

/** A workspace of a reseller tenant; its owner is a sub-account. */
const tenantWorkspace = () => {
  mocks.findWorkspace.mockResolvedValue({
    id: "ws-1",
    ownerId: SUB_OWNER,
    tenantId: "7",
    scheduledDeletionAt: null,
    purgeStartedAt: null,
  })
  mocks.findTenant.mockResolvedValue({ id: "7", ownerId: RESELLER })
}

const seedOwner = async (
  userId: string,
  overrides: Record<string, unknown> = {},
  apiKey = "sk-reseller",
) => {
  const { encryptUtils } = await import("@chatbotx.io/encryption")
  mocks.rows.set(`${userId}:agent:openai`, {
    id: "cred-owner-1",
    userId,
    kind: "agent",
    provider: "openai",
    enabled: true,
    secret: await encryptUtils.encryptObject(
      { apiKey },
      `user-ai:${userId}:agent:openai`,
    ),
    updatedAt: new Date(),
    ...overrides,
  })
}

describe("owner-scope (reseller) keys", () => {
  test("owner enabled + platform enabled → owner key, with the handoff fields", async () => {
    await seed()
    await seedOwner("owner-1")
    await expect(resolve()).resolves.toEqual({
      ok: true,
      grant: {
        credentialKind: "agent",
        admissionKind: "llm",
        workspaceId: "ws-1",
        ownerId: "owner-1",
        credentialScope: "owner",
        credentialId: "cred-owner-1",
        credentialOwnerId: "owner-1",
        isTenantWorkspace: false,
        provider: "openai",
        apiKey: "sk-reseller",
      },
    })
  })

  test("owner disabled + platform enabled → disabled, never the platform key", async () => {
    await seed()
    await seedOwner("owner-1", { enabled: false })
    await expect(resolve()).resolves.toEqual({ ok: false, reason: "disabled" })
    expect(mocks.decrypt).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "platform-ai:agent:openai",
    )
  })

  test("owner unreadable + platform enabled → credentialUnreadable, never the platform key", async () => {
    await seed()
    await seedOwner("owner-1", { secret: { text: "x" } })
    await expect(resolve()).resolves.toEqual({
      ok: false,
      reason: "credentialUnreadable",
    })
  })

  test("a reseller's workspace with no reseller key is notConfigured and never reads the platform key", async () => {
    tenantWorkspace()
    await seed()
    const platformReads = vi.spyOn(
      (await import("@chatbotx.io/database/repositories"))
        .platformAiCredentialRepository,
      "findPlatform",
    )
    await expect(resolve()).resolves.toEqual({
      ok: false,
      reason: "notConfigured",
    })
    expect(platformReads).not.toHaveBeenCalled()
    expect(mocks.decrypt).not.toHaveBeenCalled()
    platformReads.mockRestore()
  })

  test("a root-tenant workspace with no owner key uses the platform key", async () => {
    await seed()
    await expect(resolve()).resolves.toMatchObject({
      ok: true,
      grant: { credentialScope: "platform", apiKey: "sk-platform" },
    })
  })

  test("the reseller's key serves a sub-account workspace; ownerId stays the sub-account", async () => {
    tenantWorkspace()
    await seed()
    await seedOwner(RESELLER)
    await expect(resolve()).resolves.toMatchObject({
      ok: true,
      grant: {
        ownerId: SUB_OWNER,
        credentialOwnerId: RESELLER,
        credentialScope: "owner",
        credentialId: "cred-owner-1",
        isTenantWorkspace: true,
        apiKey: "sk-reseller",
      },
    })
    // The sub-account's own row is never consulted.
    expect(mocks.repo.findForOwner).not.toHaveBeenCalledWith(
      expect.objectContaining({ userId: SUB_OWNER }),
    )
  })

  test("the row vanishing between the cache and the fresh read: tenant → notConfigured, root → platform", async () => {
    tenantWorkspace()
    await seed()
    await seedOwner(RESELLER)
    await expect(resolve()).resolves.toMatchObject({ ok: true })
    // Cache still says the owner row exists; the row itself is gone.
    mocks.rows.delete(`${RESELLER}:agent:openai`)
    await expect(resolve()).resolves.toEqual({
      ok: false,
      reason: "notConfigured",
    })

    mocks.cache.clear()
    mocks.findWorkspace.mockResolvedValue({
      id: "ws-1",
      ownerId: "owner-1",
      tenantId: "1",
      scheduledDeletionAt: null,
      purgeStartedAt: null,
    })
    await seedOwner("owner-1")
    await expect(resolve()).resolves.toMatchObject({ ok: true })
    mocks.rows.delete("owner-1:agent:openai")
    await expect(resolve()).resolves.toMatchObject({
      ok: true,
      grant: { credentialScope: "platform" },
    })
  })

  test("a reseller tenant whose Tenant row is missing still never reaches the platform key", async () => {
    mocks.findWorkspace.mockResolvedValue({
      id: "ws-1",
      ownerId: SUB_OWNER,
      tenantId: "7",
      scheduledDeletionAt: null,
      purgeStartedAt: null,
    })
    mocks.findTenant.mockResolvedValue(undefined)
    await seed()
    await expect(resolve()).resolves.toEqual({
      ok: false,
      reason: "notConfigured",
    })
  })

  test("credentialOwnerId is the tenant owner for a sub-account and the workspace owner for the root tenant", async () => {
    tenantWorkspace()
    await seedOwner(RESELLER)
    await expect(resolve()).resolves.toMatchObject({
      grant: { credentialOwnerId: RESELLER },
    })
    mocks.findWorkspace.mockResolvedValue({
      id: "ws-1",
      ownerId: "owner-1",
      tenantId: "1",
      scheduledDeletionAt: null,
      purgeStartedAt: null,
    })
    await seed()
    await expect(resolve()).resolves.toMatchObject({
      grant: { credentialOwnerId: "owner-1" },
    })
  })

  test("a missing owner row is cached: the second call does not read the owner row again", async () => {
    await seed()
    await resolve()
    const afterFirst = mocks.repo.findForOwner.mock.calls.length
    await resolve()
    // The projection is cached; only the fresh-row read of a present row would hit it.
    expect(mocks.repo.findForOwner.mock.calls.length).toBe(afterFirst)
    expect(afterFirst).toBe(1)
  })

  test("a router grant resolves the reseller's router key the same way", async () => {
    tenantWorkspace()
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    mocks.rows.set(`${RESELLER}:router:typesafe`, {
      id: "cred-owner-r",
      userId: RESELLER,
      kind: "router",
      provider: "typesafe",
      enabled: true,
      secret: await encryptUtils.encryptObject(
        { apiKey: "ts-reseller" },
        `user-ai:${RESELLER}:router:typesafe`,
      ),
      updatedAt: new Date(),
    })
    await expect(
      aiPlatformCredentialService.resolvePlatformRouterGrant({
        workspaceId: "ws-1",
        providerKind: "typesafe",
      }),
    ).resolves.toMatchObject({
      ok: true,
      grant: {
        providerKind: "typesafe",
        credentialScope: "owner",
        credentialOwnerId: RESELLER,
        ownerId: SUB_OWNER,
        apiKey: "ts-reseller",
      },
    })
  })

  test("saving and removing an owner key invalidates only the owner's cache tag", async () => {
    await seed()
    // Prime both projections.
    await aiPlatformCredentialService.getAvailability({
      workspaceId: "ws-1",
      provider: "openai",
    })
    const keys = () => [...mocks.cache.keys()]
    expect(keys().some((key) => key.includes(":platform:agent:openai"))).toBe(
      true,
    )
    expect(keys().some((key) => key.includes(":owner-1:agent:openai"))).toBe(
      true,
    )

    await aiPlatformCredentialService.saveProvider({
      provider: "openai",
      userId: "owner-1",
      input: {
        enabled: true,
        apiKey: "sk-new",
        rows: [
          { model: "gpt-5.4-mini", capability: "chat", deductionMessages: 1 },
        ],
      },
      actor: { userId: "owner-1" },
    })
    expect(keys().some((key) => key.includes(":owner-1:agent:openai"))).toBe(
      false,
    )
    expect(keys().some((key) => key.includes(":platform:agent:openai"))).toBe(
      true,
    )

    await aiPlatformCredentialService.getAvailability({
      workspaceId: "ws-1",
      provider: "openai",
    })
    await aiPlatformCredentialService.removeProvider({
      provider: "openai",
      userId: "owner-1",
      actor: { userId: "owner-1" },
    })
    expect(keys().some((key) => key.includes(":owner-1:agent:openai"))).toBe(
      false,
    )
    expect(keys().some((key) => key.includes(":platform:agent:openai"))).toBe(
      true,
    )
  })

  test("availability exposes only provider, available and reason", async () => {
    tenantWorkspace()
    await expect(
      aiPlatformCredentialService.listRouterAvailability({
        workspaceId: "ws-1",
      }),
    ).resolves.toEqual([
      {
        provider: "typesafe",
        available: false,
        reason: "notConfigured",
        models: [],
        usesPlatformKey: false,
      },
    ])
    await seedOwner(RESELLER)
    const [agent] = (
      await aiPlatformCredentialService.listAvailability({
        workspaceId: "ws-1",
      })
    ).filter((entry) => entry.provider === "openai")
    expect(agent).toEqual({
      provider: "openai",
      available: true,
      models: [],
      usesPlatformKey: false,
    })
  })
})
