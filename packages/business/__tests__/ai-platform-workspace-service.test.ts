import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (fn: (tx: object) => unknown) => fn({}) },
}))
const credentialRepository = { findActiveByOwner: vi.fn() }
const entryRepository = { listByOwnerProvider: vi.fn() }
const userQuotaRepository = { getAiCredits: vi.fn() }
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiCredentialRepository: credentialRepository,
  platformAiCatalogEntryRepository: entryRepository,
  userQuotaRepository,
  userRepository: { findIdByEmail: vi.fn() },
}))

const tenantService = { findById: vi.fn() }
vi.mock("../src/enterprise/tenant/service", () => ({ tenantService }))

const workspaceService = { findById: vi.fn(), update: vi.fn() }
vi.mock("../src/workspace/service", () => ({ workspaceService }))

vi.mock("@chatbotx.io/encryption", () => ({ encryptUtils: {} }))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(async () => undefined),
  withCache: vi.fn(
    async (_key: string, fn: () => Promise<unknown>, _options?: unknown) =>
      await fn(),
  ),
}))
vi.mock("../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))

const { aiPlatformWorkspaceService } = await import(
  "../src/ai-platform/workspace-service"
)
const { resolveAiPlatformKeyOwner } = await import(
  "../src/ai-platform/key-owner"
)
const { AiPlatformError } = await import("../src/ai-platform/types")
type Catalog = import("../src/ai-platform/types").PlatformAiCatalog
const { entriesFromCatalog } = await import("./helpers/ai-platform-entries")

const catalog: Catalog = {
  openai: {
    chat: ["gpt-big", "gpt-mini"],
    imageInput: ["gpt-mini"],
    embedding: ["ada"],
  },
  gemini: { chat: ["flash"] },
  claude: { chat: ["sonnet"] },
  deepseek: { chat: ["ds-flash"] },
}

const workspace = (overrides: Record<string, unknown> = {}) => ({
  id: "ws-1",
  ownerId: "owner-1",
  tenantId: "1",
  aiPlatformEnabled: false,
  aiPlatformFallback: true,
  ...overrides,
})

const activeRow = (overrides: Record<string, unknown> = {}) => ({
  id: "c1",
  userId: null,
  provider: "openai",
  secret: { v: 1, kid: "k", iv: "iv", text: "cipher", tag: "tag" },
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
    {
      model: "ada",
      pricing: { type: "embedding", inputMicroUsdPer1M: 100_000 },
    },
    {
      model: "retired-model",
      pricing: { type: "perCall", microUsdPerCall: 50_000 },
    },
  ],
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  entryRepository.listByOwnerProvider.mockImplementation(async ({ provider }) =>
    entriesFromCatalog(catalog)
      .filter((entry) => entry.provider === provider)
      .map(({ model, providerModel, retiresAt, ...entry }) => ({
        ...entry,
        modelKey: model,
        providerModelId: providerModel,
        retirementDate: retiresAt,
      })),
  )
  workspaceService.findById.mockResolvedValue(workspace())
  tenantService.findById.mockImplementation(async (id: string) =>
    id === "1"
      ? { id: "1", ownerId: null, aiCreditMarkupBps: 3000 }
      : { id, ownerId: "reseller-1", aiCreditMarkupBps: 5000 },
  )
  credentialRepository.findActiveByOwner.mockResolvedValue(activeRow())
  userQuotaRepository.getAiCredits.mockResolvedValue({
    limit: "10000.000",
    used: "2345.678",
    remaining: "7654.322",
  })
})

describe("resolveAiPlatformKeyOwner", () => {
  test("the root tenant uses ChatbotX's keys", async () => {
    await expect(resolveAiPlatformKeyOwner("1")).resolves.toEqual({
      ok: true,
      userId: null,
    })
    expect(tenantService.findById).not.toHaveBeenCalled()
  })

  test("a reseller tenant uses its owner's keys", async () => {
    await expect(resolveAiPlatformKeyOwner("7")).resolves.toEqual({
      ok: true,
      userId: "reseller-1",
    })
  })

  test.each([
    ["missing", undefined],
    ["without an owner", { id: "7", ownerId: null }],
  ])("a reseller tenant %s is notConfigured, never ChatbotX's keys", async (_name, tenant) => {
    tenantService.findById.mockResolvedValue(tenant)
    await expect(resolveAiPlatformKeyOwner("7")).resolves.toEqual({
      ok: false,
      reason: "notConfigured",
    })
  })
})

describe("getStatus", () => {
  test("lists enabled models at selling price, never the cost or the markup", async () => {
    const status = await aiPlatformWorkspaceService.getStatus({
      workspaceId: "ws-1",
    })

    expect(status).toEqual({
      enabled: false,
      available: true,
      autoReply: false,
      fallback: true,
      free: false,
      provider: "openai",
      models: [
        {
          model: "gpt-mini",
          name: "gpt-mini",
          providerModel: "gpt-mini",
          capabilities: ["chat", "imageInput"],
          creditPrice: { type: "token", inputPer1M: 195, outputPer1M: 780 },
        },
        {
          model: "ada",
          name: "ada",
          providerModel: "ada",
          capabilities: ["embedding"],
          creditPrice: { type: "embedding", inputPer1M: 130 },
        },
      ],
      defaultModels: {
        chat: "gpt-mini",
        imageInput: "gpt-mini",
        embedding: "ada",
      },
    })
    const json = JSON.stringify(status)
    for (const secret of ["MicroUsd", "markup", "Bps", "secret", "cipher"]) {
      expect(json).not.toContain(secret)
    }
    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith(
      null,
      expect.anything(),
    )
    expect(userQuotaRepository.getAiCredits).not.toHaveBeenCalled()
  })

  test("a reseller workspace reads its reseller's key and markup", async () => {
    workspaceService.findById.mockResolvedValue(workspace({ tenantId: "7" }))

    const status = await aiPlatformWorkspaceService.getStatus({
      workspaceId: "ws-1",
    })

    expect(tenantService.findById).toHaveBeenCalledTimes(1)
    expect(entryRepository.listByOwnerProvider).toHaveBeenCalledWith(
      { userId: "reseller-1", provider: "openai" },
      expect.anything(),
    )
    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith(
      "reseller-1",
      expect.anything(),
    )
    expect(status.models[0]?.creditPrice).toEqual({
      type: "token",
      inputPer1M: 225,
      outputPer1M: 900,
    })
  })

  test("not configured: available false without diagnostics or account balance", async () => {
    credentialRepository.findActiveByOwner.mockResolvedValue(undefined)
    workspaceService.findById.mockResolvedValue(
      workspace({ aiPlatformEnabled: true }),
    )

    await expect(
      aiPlatformWorkspaceService.getStatus({ workspaceId: "ws-1" }),
    ).resolves.toEqual({
      enabled: true,
      available: false,
      autoReply: false,
      fallback: true,
      free: false,
      reason: "notConfigured",
      models: [],
      defaultModels: {},
    })
  })

  test("a reseller tenant without keys never falls back to ChatbotX's", async () => {
    workspaceService.findById.mockResolvedValue(workspace({ tenantId: "7" }))
    credentialRepository.findActiveByOwner.mockImplementation(
      async (owner: string | null) =>
        owner === null ? activeRow() : undefined,
    )

    const status = await aiPlatformWorkspaceService.getStatus({
      workspaceId: "ws-1",
    })

    expect(status.available).toBe(false)
    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledTimes(1)
    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith(
      "reseller-1",
      expect.anything(),
    )
  })

  test("workspace status never exposes account credit balances", async () => {
    userQuotaRepository.getAiCredits.mockResolvedValue(undefined)
    const status = await aiPlatformWorkspaceService.getStatus({
      workspaceId: "ws-1",
    })
    expect(status).not.toHaveProperty("credits")
    expect(userQuotaRepository.getAiCredits).not.toHaveBeenCalled()
  })

  test("negative account balances do not change the model selection contract", async () => {
    userQuotaRepository.getAiCredits.mockResolvedValue({
      limit: "10.000",
      used: "10.250",
      remaining: "-0.250",
    })
    const status = await aiPlatformWorkspaceService.getStatus({
      workspaceId: "ws-1",
    })
    expect(status).not.toHaveProperty("credits")
    expect(status.models.length).toBeGreaterThan(0)
  })
})

describe("isAvailable", () => {
  test("true with an active provider, without reading credits", async () => {
    await expect(
      aiPlatformWorkspaceService.isAvailable({ workspaceId: "ws-1" }),
    ).resolves.toBe(true)
    expect(userQuotaRepository.getAiCredits).not.toHaveBeenCalled()
  })

  test("an enabled workspace can access the switch during a provider outage", async () => {
    workspaceService.findById.mockResolvedValue(
      workspace({ aiPlatformEnabled: true }),
    )
    await expect(
      aiPlatformWorkspaceService.isAvailable({ workspaceId: "ws-1" }),
    ).resolves.toBe(true)
    expect(credentialRepository.findActiveByOwner).not.toHaveBeenCalled()
  })

  test("false when the tenant has no active provider", async () => {
    credentialRepository.findActiveByOwner.mockResolvedValue(undefined)
    await expect(
      aiPlatformWorkspaceService.isAvailable({ workspaceId: "ws-1" }),
    ).resolves.toBe(false)
  })
})

describe("setEnabled", () => {
  test("writes through workspaceService.update (cache drop + audit), then returns the new status", async () => {
    workspaceService.findById
      .mockResolvedValueOnce(workspace())
      .mockResolvedValueOnce(workspace({ aiPlatformEnabled: true }))

    const status = await aiPlatformWorkspaceService.setEnabled({
      workspaceId: "ws-1",
      enabled: true,
    })

    expect(workspaceService.update).toHaveBeenCalledExactlyOnceWith({
      id: "ws-1",
      data: { aiPlatformEnabled: true },
    })
    expect(status.enabled).toBe(true)
  })

  test("turning on is refused while not configured, and nothing is written", async () => {
    credentialRepository.findActiveByOwner.mockResolvedValue(undefined)

    const promise = aiPlatformWorkspaceService.setEnabled({
      workspaceId: "ws-1",
      enabled: true,
    })

    await expect(promise).rejects.toBeInstanceOf(AiPlatformError)
    await expect(promise).rejects.toMatchObject({ reason: "notConfigured" })
    expect(workspaceService.update).not.toHaveBeenCalled()
  })

  test("turning off always works, even when not configured", async () => {
    credentialRepository.findActiveByOwner.mockResolvedValue(undefined)

    await aiPlatformWorkspaceService.setEnabled({
      workspaceId: "ws-1",
      enabled: false,
    })

    expect(workspaceService.update).toHaveBeenCalledExactlyOnceWith({
      id: "ws-1",
      data: { aiPlatformEnabled: false, aiPlatformAutoReply: false },
    })
  })

  test.each([
    true,
    false,
  ])("fallback=%s is written alone, whatever the main switch or provider", async (fallback) => {
    credentialRepository.findActiveByOwner.mockResolvedValue(undefined)
    workspaceService.findById.mockResolvedValue(
      workspace({ aiPlatformFallback: fallback }),
    )

    const status = await aiPlatformWorkspaceService.setEnabled({
      workspaceId: "ws-1",
      fallback,
    })

    expect(workspaceService.update).toHaveBeenCalledExactlyOnceWith({
      id: "ws-1",
      data: { aiPlatformFallback: fallback },
    })
    expect(status).toMatchObject({ enabled: false, fallback })
  })
})

test("the reseller's own workspace is free without exposing account balances", async () => {
  workspaceService.findById.mockResolvedValue(
    workspace({
      ownerId: "reseller-1",
      tenantId: "7",
      aiPlatformEnabled: true,
      aiPlatformAutoReply: true,
    }),
  )
  userQuotaRepository.getAiCredits.mockResolvedValue({
    limit: "1.000000",
    used: "1.000001",
    remaining: "-0.000001",
  })
  const status = await aiPlatformWorkspaceService.getStatus({
    workspaceId: "ws-1",
  })
  expect(status).toMatchObject({
    autoReply: true,
    free: true,
  })
  expect(status.models[0]?.creditPrice).toEqual({
    type: "token",
    inputPer1M: 0,
    outputPer1M: 0,
  })
})
