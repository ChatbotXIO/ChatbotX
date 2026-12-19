import { beforeEach, describe, expect, test, vi } from "vitest"

const entryRepository = {
  lockOwner: vi.fn(),
  listByOwner: vi.fn(),
  listByOwnerProvider: vi.fn(),
  insertMany: vi.fn(),
  updateIdentity: vi.fn(),
  setPositions: vi.fn(),
  softDelete: vi.fn(),
}
const credentialRepository = {
  findByOwnerProvider: vi.fn(),
  saveModels: vi.fn(),
}
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiCredentialRepository: credentialRepository,
  platformAiCatalogEntryRepository: entryRepository,
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: async (fn: (tx: object) => unknown) => await fn({}) },
}))

const redis = {
  invalidateCacheByTags: vi.fn(async () => undefined),
  withCache: vi.fn(
    async (_key: string, fn: () => Promise<unknown>, _options?: unknown) =>
      await fn(),
  ),
}
vi.mock("@chatbotx.io/redis", () => redis)
vi.mock("../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))

const { aiPlatformModelService } = await import(
  "../src/ai-platform/model-service"
)
type Scope = import("../src/ai-platform/types").AiPlatformScope

const PLATFORM: Scope = { kind: "platform" }
const RESELLER: Scope = { kind: "reseller", userId: "10", tenantId: "7" }

const dbRow = (model: string, position: number) => ({
  id: model,
  userId: null,
  provider: "openai",
  modelKey: model,
  name: model,
  providerModelId: model,
  capabilities: ["chat"],
  suggestedDefaultFor: [],
  position,
  retirementDate: null,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
})

let suggested: Record<
  string,
  import("../src/ai-platform/model-service").AiPlatformModelInput[]
> = {}
vi.mock("../src/ai-platform/suggested-models", () => ({
  platformAiSuggestedModels: new Proxy(
    {},
    { get: (_target, key) => suggested[String(key)] ?? [] },
  ),
}))

const chat = (model: string) => ({
  model,
  name: `Name ${model}`,
  providerModel: model,
  capabilities: ["chat" as const],
})

beforeEach(() => {
  vi.clearAllMocks()
  credentialRepository.findByOwnerProvider.mockResolvedValue(undefined)
  suggested = { openai: [chat("a"), chat("b"), chat("c")], gemini: [] }
  entryRepository.listByOwnerProvider.mockResolvedValue([])
  entryRepository.insertMany.mockImplementation(
    async ({ entries }: { entries: { model: string }[] }) =>
      entries.map((entry, index) => dbRow(entry.model, index)),
  )
})

describe("add", () => {
  test("adds after the provider's last model, for the scope's owner, and drops its cache", async () => {
    entryRepository.listByOwnerProvider.mockResolvedValue([
      dbRow("a", 0),
      dbRow("b", 4),
    ])
    await aiPlatformModelService.add({
      scope: RESELLER,
      provider: "openai",
      input: chat("c"),
    })
    expect(entryRepository.insertMany).toHaveBeenCalledWith(
      {
        userId: "10",
        startPosition: 5,
        entries: [
          expect.objectContaining({
            provider: "openai",
            model: "c",
            name: "Name c",
            capabilities: ["chat"],
          }),
        ],
      },
      expect.anything(),
    )
    expect(redis.invalidateCacheByTags).toHaveBeenCalledWith(["ai-cred:u:10"])
  })

  test("starts at position 0 for the first model of the ChatbotX owner", async () => {
    await aiPlatformModelService.add({
      scope: PLATFORM,
      provider: "gemini",
      input: chat("flash"),
    })
    expect(entryRepository.insertMany).toHaveBeenCalledWith(
      expect.objectContaining({ userId: null, startPosition: 0 }),
      expect.anything(),
    )
    expect(redis.invalidateCacheByTags).toHaveBeenCalledWith(["ai-cred:p"])
  })

  test("an embedding model is not added by hand", async () => {
    await expect(
      aiPlatformModelService.add({
        scope: PLATFORM,
        provider: "openai",
        input: { ...chat("x"), capabilities: ["embedding"] },
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    expect(entryRepository.insertMany).not.toHaveBeenCalled()
  })

  test("a model the owner already lists is refused", async () => {
    entryRepository.listByOwnerProvider.mockResolvedValue([dbRow("c", 0)])
    entryRepository.insertMany.mockResolvedValue([])
    await expect(
      aiPlatformModelService.add({
        scope: PLATFORM,
        provider: "openai",
        input: chat("c"),
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
  })

  test("rejects an id or key that is not a valid model name", async () => {
    await expect(
      aiPlatformModelService.add({
        scope: PLATFORM,
        provider: "openai",
        input: { ...chat("bad id"), providerModel: "bad key" },
      }),
    ).rejects.toThrow()
    expect(entryRepository.insertMany).not.toHaveBeenCalled()
  })
})

describe("addSuggested", () => {
  const embedding = (model: string, providerModel = model) => ({
    model,
    name: "Embedding",
    providerModel,
    capabilities: ["embedding" as const],
    suggestedDefaultFor: ["embedding" as const],
  })

  test("adds the picks in order and skips a model that is already listed", async () => {
    entryRepository.listByOwnerProvider.mockResolvedValue([dbRow("a", 0)])
    await aiPlatformModelService.addSuggested({
      scope: PLATFORM,
      provider: "openai",
      models: ["c", "a", "b", "b"],
    })
    const call = entryRepository.insertMany.mock.calls[0]?.[0]
    expect(call.entries.map((entry: { model: string }) => entry.model)).toEqual(
      ["b", "c"],
    )
    expect(call.startPosition).toBe(1)
  })

  test("keeps the capabilities a model is suggested as default for", async () => {
    suggested.openai = [{ ...chat("a"), suggestedDefaultFor: ["chat"] }]
    await aiPlatformModelService.addSuggested({
      scope: PLATFORM,
      provider: "openai",
      models: ["a"],
    })
    expect(
      entryRepository.insertMany.mock.calls[0]?.[0].entries[0],
    ).toMatchObject({ suggestedDefaultFor: ["chat"] })
  })

  test("the embedding model is exactly the one the provider embeds with", async () => {
    suggested.openai = [embedding("text-embedding-ada-002")]
    suggested.gemini = [embedding("gemini-embedding-001")]
    await aiPlatformModelService.addSuggested({
      scope: PLATFORM,
      provider: "openai",
      models: ["text-embedding-ada-002"],
    })
    await aiPlatformModelService.addSuggested({
      scope: PLATFORM,
      provider: "gemini",
      models: ["gemini-embedding-001"],
    })
    expect(entryRepository.insertMany).toHaveBeenCalledTimes(2)
  })

  test("any other embedding model, key or provider is refused", async () => {
    for (const [provider, suggestion] of [
      ["openai", embedding("text-embedding-3-small")],
      ["openai", embedding("text-embedding-ada-002", "other-key")],
      ["claude", embedding("text-embedding-ada-002")],
      [
        "openai",
        {
          ...embedding("text-embedding-ada-002"),
          capabilities: ["embedding" as const, "chat" as const],
        },
      ],
    ] as const) {
      suggested[provider] = [suggestion]
      await expect(
        aiPlatformModelService.addSuggested({
          scope: PLATFORM,
          provider,
          models: [suggestion.model],
        }),
      ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    }
    expect(entryRepository.insertMany).not.toHaveBeenCalled()
  })

  test("a provider cannot list more than 200 models", async () => {
    suggested.openai = [chat("one-more")]
    entryRepository.listByOwnerProvider.mockResolvedValue(
      Array.from({ length: 200 }, (_, index) => dbRow(`m${index}`, index)),
    )
    await expect(
      aiPlatformModelService.addSuggested({
        scope: PLATFORM,
        provider: "openai",
        models: ["one-more"],
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
  })
})

describe("reads", () => {
  test("the owner's entries are cached under the owner's credential tag", async () => {
    entryRepository.listByOwner.mockResolvedValue([dbRow("a", 0)])
    const entries = await aiPlatformModelService.entriesForOwner("10")
    expect(redis.withCache).toHaveBeenCalledWith(
      "ai-cred:u:10:entries:v2",
      expect.any(Function),
      { tags: ["ai-cred:u:10"] },
    )
    expect(entries).toEqual([
      {
        provider: "openai",
        model: "a",
        name: "a",
        providerModel: "a",
        capabilities: ["chat"],
        suggestedDefaultFor: [],
        position: 0,
        retiresAt: null,
      },
    ])
  })

  test("the admin screens read fresh, for the scope's owner only", async () => {
    entryRepository.listByOwner.mockResolvedValue([])
    await aiPlatformModelService.listForScope(RESELLER)
    expect(entryRepository.listByOwner).toHaveBeenCalledWith("10")
    expect(redis.withCache).not.toHaveBeenCalled()
  })
})

describe("model administration", () => {
  beforeEach(() => {
    entryRepository.listByOwnerProvider.mockResolvedValue([
      dbRow("a", 0),
      dbRow("b", 1),
    ])
  })
  test("suggestions report which models this owner added", async () => {
    const result = await aiPlatformModelService.suggest({
      scope: RESELLER,
      provider: "openai",
    })
    expect(result.map(({ model, added }) => [model, added])).toEqual([
      ["a", true],
      ["b", true],
      ["c", false],
    ])
    expect(entryRepository.listByOwnerProvider).toHaveBeenCalledWith(
      { userId: "10", provider: "openai" },
      undefined,
    )
  })
  test("unknown suggestions are refused before writing", async () => {
    await expect(
      aiPlatformModelService.addSuggested({
        scope: PLATFORM,
        provider: "openai",
        models: ["injected"],
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    expect(entryRepository.insertMany).not.toHaveBeenCalled()
  })
  test("updates the identity in the owner's transaction and invalidates", async () => {
    await aiPlatformModelService.update({
      scope: RESELLER,
      provider: "openai",
      input: { model: "a", name: "Renamed", providerModel: "new-key" },
    })
    expect(entryRepository.updateIdentity).toHaveBeenCalledWith(
      {
        userId: "10",
        provider: "openai",
        model: "a",
        name: "Renamed",
        providerModel: "new-key",
      },
      expect.anything(),
    )
    expect(redis.invalidateCacheByTags).toHaveBeenCalledWith(["ai-cred:u:10"])
  })
  test("reorders only distinct models listed by the owner", async () => {
    await aiPlatformModelService.reorder({
      scope: PLATFORM,
      provider: "openai",
      models: ["b", "a"],
    })
    expect(entryRepository.setPositions).toHaveBeenCalledWith(
      { userId: null, provider: "openai", order: ["b", "a"] },
      expect.anything(),
    )
    for (const models of [["a", "a"], ["other-owner"]]) {
      await expect(
        aiPlatformModelService.reorder({
          scope: PLATFORM,
          provider: "openai",
          models,
        }),
      ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    }
  })
  test("refuses deleting an enabled model or a saved default", async () => {
    for (const credential of [
      {
        models: [
          {
            model: "a",
            pricing: {
              type: "token",
              inputMicroUsdPer1M: 1,
              outputMicroUsdPer1M: 1,
            },
          },
        ],
        defaultModels: {},
      },
      { models: [], defaultModels: { chat: "a" } },
    ]) {
      credentialRepository.findByOwnerProvider.mockResolvedValue(credential)
      await expect(
        aiPlatformModelService.remove({
          scope: RESELLER,
          provider: "openai",
          model: "a",
        }),
      ).rejects.toMatchObject({ reason: "modelInUse" })
    }
    expect(entryRepository.softDelete).not.toHaveBeenCalled()
  })
  test("removes a disabled model and its retained price without changing enabled models", async () => {
    credentialRepository.findByOwnerProvider.mockResolvedValue({
      models: [],
      defaultModels: {},
      disabledModels: [
        {
          model: "a",
          pricing: {
            type: "token",
            inputMicroUsdPer1M: 1,
            outputMicroUsdPer1M: 1,
          },
        },
      ],
    })
    await aiPlatformModelService.remove({
      scope: RESELLER,
      provider: "openai",
      model: "a",
    })
    expect(entryRepository.softDelete).toHaveBeenCalledWith(
      { userId: "10", provider: "openai", models: ["a"] },
      expect.anything(),
    )
    expect(credentialRepository.saveModels).not.toHaveBeenCalled()
  })
})
