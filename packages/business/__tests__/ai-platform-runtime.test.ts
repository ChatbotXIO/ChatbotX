import { beforeEach, describe, expect, test, vi } from "vitest"

const credentialRepository = { findActiveByOwner: vi.fn() }
const entryRepository = { listByOwner: vi.fn() }
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiCredentialRepository: credentialRepository,
  platformAiCatalogEntryRepository: entryRepository,
  platformAiUsageRepository: { addDaily: vi.fn() },
  userQuotaRepository: {
    getAiCredits: vi.fn(),
    incrementAiCreditUsed: vi.fn(),
  },
  userRepository: { findIdByEmail: vi.fn(), listEmails: vi.fn() },
  workspaceRepository: { listNames: vi.fn() },
}))

const tenantService = { findById: vi.fn() }
vi.mock("../src/enterprise/tenant/service", () => ({ tenantService }))

const workspaceService = { findById: vi.fn() }
vi.mock("../src/workspace/service", () => ({ workspaceService }))

vi.mock("../src/user-quota/service", () => ({
  userQuotaService: { invalidate: vi.fn() },
}))

const decryptObject = vi.fn()
vi.mock("@chatbotx.io/encryption", () => ({ encryptUtils: { decryptObject } }))

const cacheWrites: { key: string; value: unknown; tags: unknown }[] = []
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(async () => undefined),
  withCache: vi.fn(
    async (
      key: string,
      fn: () => Promise<unknown>,
      options?: { tags?: string[] },
    ) => {
      const value = await fn()
      cacheWrites.push({ key, value, tags: options?.tags })
      return value
    },
  ),
}))

const { resolvePlatformGrant, sealPlatformGrant } = await import(
  "../src/ai-platform/runtime"
)

const SECRET = { v: 1, kid: "k", iv: "iv", text: "cipher", tag: "tag" }
const PLAIN_KEY = "sk-live-plaintext-key"

/** The owner lists the model every row enables. */
const entryOf = (model: string, name = model, providerModel = model) => ({
  provider: "openai",
  modelKey: model,
  name,
  providerModelId: providerModel,
  capabilities: ["chat"],
  suggestedDefaultFor: [],
  position: 0,
  retirementDate: null,
})

const row = (
  userId: string | null,
  overrides: Record<string, unknown> = {},
) => ({
  id: "c1",
  userId,
  provider: "openai",
  secret: SECRET,
  isActive: true,
  models: [
    {
      model: "gpt-mini",
      pricing: {
        type: "token",
        inputMicroUsdPer1M: 150_000,
        outputMicroUsdPer1M: 600_000,
      },
    },
  ],
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
})

/** Tenant 1 = root; tenant 7 = reseller X (owner "x"); tenant 9 = no owner. */
const tenants: Record<
  string,
  { id: string; ownerId: string | null; aiCreditMarkupBps: number }
> = {
  "1": { id: "1", ownerId: null, aiCreditMarkupBps: 3000 },
  "7": { id: "7", ownerId: "x", aiCreditMarkupBps: 5000 },
  "9": { id: "9", ownerId: null, aiCreditMarkupBps: 3000 },
}

const workspace = (overrides: Record<string, unknown> = {}) => ({
  id: "ws-1",
  ownerId: "x",
  tenantId: "1",
  aiPlatformEnabled: true,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  cacheWrites.length = 0
  entryRepository.listByOwner.mockResolvedValue([entryOf("gpt-mini")])
  tenantService.findById.mockImplementation(async (id: string) => tenants[id])
  credentialRepository.findActiveByOwner.mockImplementation(
    async (userId: string | null) =>
      userId === null || userId === "x" ? row(userId) : undefined,
  )
  decryptObject.mockResolvedValue({ apiKey: PLAIN_KEY })
})

describe("resolvePlatformGrant: whose key, who pays (white-label table)", () => {
  test("X's workspace on the root tenant: ChatbotX key, charged to X at the root markup", async () => {
    workspaceService.findById.mockResolvedValue(workspace({ tenantId: "1" }))

    const result = await resolvePlatformGrant("ws-1")

    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith(null)
    expect(result.grant).toMatchObject({
      ownerId: "x",
      tenantId: "1",
      provider: "openai",
      markupBps: 3000,
      free: false,
    })
    expect(result.grant.apiKey).toBe(PLAIN_KEY)
  })

  test("X's workspace on X's domain: X's key, free (owner holds the key)", async () => {
    workspaceService.findById.mockResolvedValue(workspace({ tenantId: "7" }))

    const result = await resolvePlatformGrant("ws-1")

    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith("x")
    expect(result).toMatchObject({
      ok: true,
      grant: { ownerId: "x", free: true, markupBps: 5000 },
    })
  })

  test("customer A's workspace on X's domain: X's key, charged to A at X's markup", async () => {
    workspaceService.findById.mockResolvedValue(
      workspace({ ownerId: "a", tenantId: "7" }),
    )

    const result = await resolvePlatformGrant("ws-1")

    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith("x")
    expect(result).toMatchObject({
      ok: true,
      grant: { ownerId: "a", free: false, markupBps: 5000 },
    })
  })

  test("a reseller without a key, or a tenant without an owner, is notConfigured, never ChatbotX's key", async () => {
    credentialRepository.findActiveByOwner.mockImplementation(
      async (userId: string | null) =>
        userId === null ? row(null) : undefined,
    )
    workspaceService.findById.mockResolvedValue(
      workspace({ ownerId: "a", tenantId: "7" }),
    )
    expect(await resolvePlatformGrant("ws-1")).toEqual({
      ok: false,
      reason: "notConfigured",
    })

    workspaceService.findById.mockResolvedValue(
      workspace({ ownerId: "a", tenantId: "9" }),
    )
    expect(await resolvePlatformGrant("ws-1")).toEqual({
      ok: false,
      reason: "notConfigured",
    })
    expect(credentialRepository.findActiveByOwner).not.toHaveBeenCalledWith(
      null,
    )
  })
})

describe("resolvePlatformGrant: refusals", () => {
  test("a workspace that turned the AI Platform off is refused before any key is read", async () => {
    workspaceService.findById.mockResolvedValue(
      workspace({ aiPlatformEnabled: false }),
    )

    expect(await resolvePlatformGrant("ws-1")).toEqual({
      ok: false,
      reason: "workspaceDisabled",
    })
    expect(credentialRepository.findActiveByOwner).not.toHaveBeenCalled()
    expect(decryptObject).not.toHaveBeenCalled()
  })

  test("an active provider without enabled models is disabled", async () => {
    workspaceService.findById.mockResolvedValue(workspace())
    credentialRepository.findActiveByOwner.mockResolvedValue(
      row(null, { models: [] }),
    )

    expect(await resolvePlatformGrant("ws-1")).toEqual({
      ok: false,
      reason: "disabled",
    })
  })

  test("a key that does not decrypt is credentialUnreadable", async () => {
    workspaceService.findById.mockResolvedValue(workspace())
    decryptObject.mockRejectedValue(new Error("bad tag"))

    expect(await resolvePlatformGrant("ws-1")).toEqual({
      ok: false,
      reason: "credentialUnreadable",
    })
  })
})

describe("the plaintext key never reaches a cache or a log", () => {
  test("the cached credential row holds only the encrypted secret, under the owner's tag", async () => {
    workspaceService.findById.mockResolvedValue(workspace({ tenantId: "7" }))

    await resolvePlatformGrant("ws-1")

    const credentialWrites = cacheWrites.filter(({ key }) =>
      key.endsWith(":active:v2"),
    )
    expect(credentialWrites).toHaveLength(1)
    expect(credentialWrites[0]?.tags).toEqual(["ai-cred:u:x"])
    // The owner's model list is cached under the same tag, so one write drops both.
    expect(cacheWrites.some(({ key }) => key.endsWith(":entries:v2"))).toBe(
      true,
    )
    for (const { tags } of cacheWrites) {
      expect(tags).toEqual(["ai-cred:u:x"])
    }
    expect(JSON.stringify(cacheWrites)).not.toContain(PLAIN_KEY)
    expect(credentialWrites[0]?.value).toMatchObject({ secret: SECRET })
  })

  test("a sealed grant hides apiKey from JSON, spreading and keys, and is frozen", () => {
    const grant = sealPlatformGrant(
      {
        workspaceId: "ws-1",
        ownerId: "a",
        tenantId: "1",
        provider: "openai",
        markupBps: 3000,
        free: false,
        models: [],
        modelEntries: [],
        catalog: { openai: {}, gemini: {}, claude: {}, deepseek: {} },
        defaultModels: {},
      },
      PLAIN_KEY,
    )

    expect(grant.apiKey).toBe(PLAIN_KEY)
    expect(JSON.stringify(grant)).not.toContain(PLAIN_KEY)
    expect(JSON.stringify({ ...grant })).not.toContain(PLAIN_KEY)
    expect(Object.keys(grant)).not.toContain("apiKey")
    expect(Object.isFrozen(grant)).toBe(true)
  })
})
