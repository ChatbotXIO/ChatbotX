import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (fn: (tx: object) => unknown) => fn({}) },
}))
const credentialRepository = { findActiveByOwner: vi.fn() }
const entryRepository = { listByOwnerProvider: vi.fn() }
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
  entryRepository.listByOwnerProvider.mockResolvedValue([entryOf("gpt-mini")])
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
    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith(
      null,
      expect.anything(),
    )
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

    expect(tenantService.findById).toHaveBeenCalledTimes(1)
    expect(entryRepository.listByOwnerProvider).toHaveBeenCalledWith(
      { userId: "x", provider: "openai" },
      expect.anything(),
    )
    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith(
      "x",
      expect.anything(),
    )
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

    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith(
      "x",
      expect.anything(),
    )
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
      expect.anything(),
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
  test("a fresh grant bypasses both caches, including after key removal", async () => {
    workspaceService.findById.mockResolvedValue(workspace({ tenantId: "7" }))
    expect((await resolvePlatformGrant("ws-1")).ok).toBe(true)
    credentialRepository.findActiveByOwner.mockResolvedValue(undefined)
    expect((await resolvePlatformGrant("ws-1")).ok).toBe(false)
    expect(cacheWrites).toEqual([])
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
