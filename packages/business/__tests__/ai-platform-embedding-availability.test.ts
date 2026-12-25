import { beforeEach, describe, expect, test, vi } from "vitest"

vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: (fn: (tx: object) => unknown) => fn({}) },
}))

const credentialRepository = { findActiveByOwner: vi.fn() }
const entryRepository = { listByOwnerProvider: vi.fn() }
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiCredentialRepository: credentialRepository,
  platformAiCatalogEntryRepository: entryRepository,
  userQuotaRepository: { getAiCredits: vi.fn() },
  userRepository: { findIdByEmail: vi.fn() },
}))

const tenantService = { findById: vi.fn() }
vi.mock("../src/enterprise/tenant/service", () => ({ tenantService }))

const workspaceService = { findById: vi.fn(), update: vi.fn() }
vi.mock("../src/workspace/service", () => ({ workspaceService }))

const integrationOpenAIService = { findByWorkspaceId: vi.fn() }
vi.mock("../src/integration-openai/service", () => ({
  integrationOpenAIService,
}))
const integrationGeminiService = { findByWorkspaceId: vi.fn() }
vi.mock("../src/integration-gemini/service", () => ({
  integrationGeminiService,
}))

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

const workspace = (overrides: Record<string, unknown> = {}) => ({
  id: "ws-1",
  ownerId: "owner-1",
  tenantId: "1",
  aiPlatformEnabled: true,
  ...overrides,
})

/** The owner lists every model a row enables. */
const row = (provider: string, models: string[]) => {
  entryRepository.listByOwnerProvider.mockResolvedValue(
    models.map((model, position) => ({
      provider,
      modelKey: model,
      name: model,
      providerModelId: model,
      capabilities: [model.includes("embedding") ? "embedding" : "chat"],
      suggestedDefaultFor: [],
      position,
      retirementDate: null,
    })),
  )
  return rowOf(provider, models)
}

const rowOf = (provider: string, models: string[]) => ({
  id: "c1",
  userId: null,
  provider,
  secret: { v: 1, kid: "k", iv: "iv", text: "cipher", tag: "tag" },
  isActive: true,
  models: models.map((model) => ({
    model,
    pricing: model.includes("embedding")
      ? { type: "embedding", inputMicroUsdPer1M: 100_000 }
      : {
          type: "token",
          inputMicroUsdPer1M: 150_000,
          outputMicroUsdPer1M: 600_000,
        },
  })),
  createdAt: new Date(),
  updatedAt: new Date(),
})

beforeEach(() => {
  vi.clearAllMocks()
  integrationOpenAIService.findByWorkspaceId.mockResolvedValue(undefined)
  integrationGeminiService.findByWorkspaceId.mockResolvedValue(undefined)
  workspaceService.findById.mockResolvedValue(workspace())
  tenantService.findById.mockImplementation(async (id: string) => ({
    id,
    ownerId: id === "1" ? null : "reseller-1",
    aiCreditMarkupBps: 3000,
  }))
  credentialRepository.findActiveByOwner.mockResolvedValue(
    row("openai", ["gpt-4o-mini", "text-embedding-ada-002"]),
  )
})

const get = () => aiPlatformWorkspaceService.getEmbeddingAvailability("ws-1")

describe("aiPlatformWorkspaceService.getEmbeddingAvailability", () => {
  test("the workspace's own OpenAI key comes first, even with AI Platform on", async () => {
    integrationOpenAIService.findByWorkspaceId.mockResolvedValue({ id: "o" })
    integrationGeminiService.findByWorkspaceId.mockResolvedValue({ id: "g" })

    await expect(get()).resolves.toEqual({
      kind: "own",
      provider: "openai",
      model: "text-embedding-ada-002",
      modelKey: "openai:text-embedding-ada-002",
    })
    expect(credentialRepository.findActiveByOwner).not.toHaveBeenCalled()
  })

  test("then the workspace's own Gemini key", async () => {
    integrationGeminiService.findByWorkspaceId.mockResolvedValue({ id: "g" })

    await expect(get()).resolves.toMatchObject({
      kind: "own",
      provider: "gemini",
      modelKey: "gemini:gemini-embedding-001",
    })
  })

  test("AI Platform with OpenAI embeds with ada-002, charged to the owner", async () => {
    await expect(get()).resolves.toEqual({
      kind: "aiPlatform",
      provider: "openai",
      model: "text-embedding-ada-002",
      modelKey: "openai:text-embedding-ada-002",
      free: false,
      ownerId: "owner-1",
    })
  })

  test.each([
    ["1", "owner-1", false],
    ["7", "owner-1", false],
    ["7", "reseller-1", true],
  ] as const)("Gemini embedding in tenant %s for %s has free=%s", async (tenantId, ownerId, free) => {
    credentialRepository.findActiveByOwner.mockResolvedValue(
      row("gemini", ["gemini-2.5-flash", "gemini-embedding-001"]),
    )
    workspaceService.findById.mockResolvedValue(
      workspace({ tenantId, ownerId }),
    )
    await expect(get()).resolves.toEqual({
      kind: "aiPlatform",
      provider: "gemini",
      model: "gemini-embedding-001",
      modelKey: "gemini:gemini-embedding-001",
      ownerId,
      free,
    })
  })

  test("a white-label owner's own workspace embeds for free", async () => {
    workspaceService.findById.mockResolvedValue(
      workspace({ tenantId: "7", ownerId: "reseller-1" }),
    )

    await expect(get()).resolves.toMatchObject({
      kind: "aiPlatform",
      free: true,
    })
    expect(credentialRepository.findActiveByOwner).toHaveBeenCalledWith(
      "reseller-1",
      expect.anything(),
    )
  })

  test.each([
    ["Claude", row("claude", ["claude-sonnet-4-5"])],
    ["DeepSeek", row("deepseek", ["deepseek-v4-flash"])],
  ])("%s cannot embed: none", async (_name, credential) => {
    credentialRepository.findActiveByOwner.mockResolvedValue(credential)

    await expect(get()).resolves.toEqual({ kind: "none" })
  })

  test("OpenAI without its embedding model enabled: none", async () => {
    credentialRepository.findActiveByOwner.mockResolvedValue(
      row("openai", ["gpt-4o-mini"]),
    )

    await expect(get()).resolves.toEqual({ kind: "none" })
  })

  test("AI Platform turned off for the workspace: none", async () => {
    workspaceService.findById.mockResolvedValue(
      workspace({ aiPlatformEnabled: false }),
    )

    await expect(get()).resolves.toEqual({ kind: "none" })
    expect(credentialRepository.findActiveByOwner).not.toHaveBeenCalled()
  })

  test("a reseller tenant without an owner never falls back to ChatbotX's key", async () => {
    workspaceService.findById.mockResolvedValue(workspace({ tenantId: "9" }))
    tenantService.findById.mockResolvedValue({ id: "9", ownerId: null })

    await expect(get()).resolves.toEqual({ kind: "none" })
    expect(credentialRepository.findActiveByOwner).not.toHaveBeenCalled()
  })

  test("no active credential: none", async () => {
    credentialRepository.findActiveByOwner.mockResolvedValue(undefined)

    await expect(get()).resolves.toEqual({ kind: "none" })
  })
})
