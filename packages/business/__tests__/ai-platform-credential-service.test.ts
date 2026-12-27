import { beforeEach, describe, expect, test, vi } from "vitest"
import { saveModels } from "./helpers/ai-platform-entries"

const repository = {
  findActiveByOwner: vi.fn(),
  findActiveProviderByOwner: vi.fn(),
  listByOwner: vi.fn(),
  findByOwnerProvider: vi.fn(),
  upsertKey: vi.fn(),
  setActive: vi.fn(),
  deactivate: vi.fn(),
  saveModels: vi.fn(),
  remove: vi.fn(),
}
const entryRepository = {
  lockOwner: vi.fn(),
  consumeSuggestedDefaults: vi.fn(),
  listByOwner: vi.fn(),
  listByOwnerProvider: vi.fn(),
  insertMany: vi.fn(),
  updateIdentity: vi.fn(),
  setPositions: vi.fn(),
  softDelete: vi.fn(),
}
vi.mock("@chatbotx.io/database/repositories", () => ({
  platformAiCredentialRepository: repository,
  platformAiCatalogEntryRepository: entryRepository,
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: { transaction: async (fn: (tx: object) => unknown) => await fn({}) },
}))

const tenantService = { findById: vi.fn(), setAiCreditMarkup: vi.fn() }
vi.mock("../src/enterprise/tenant/service", () => ({ tenantService }))

const encryptUtils = { encryptObject: vi.fn(), decryptObject: vi.fn() }
vi.mock("@chatbotx.io/encryption", () => ({ encryptUtils }))

vi.mock("../src/audit/dispatcher", () => ({ dispatchAuditRecord: vi.fn() }))

const { aiPlatformCredentialService } = await import(
  "../src/ai-platform/credential-service"
)
const { AiPlatformError } = await import("../src/ai-platform/types")
type Scope = import("../src/ai-platform/types").AiPlatformScope

const entryRow = (
  provider: string,
  model: string,
  capabilities: string[],
  position = 0,
  extra: Record<string, unknown> = {},
) => ({
  id: `${provider}-${model}`,
  userId: null,
  provider,
  modelKey: model,
  name: model,
  providerModelId: model,
  capabilities,
  suggestedDefaultFor: [],
  position,
  retirementDate: null,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...extra,
})

// What the owner lists (the admin added these models).
let entryRows = [
  entryRow("openai", "gpt-mini", ["chat"], 0),
  entryRow("openai", "gpt-image", ["imageGenerate"], 1),
  entryRow("openai", "ada", ["embedding"], 2),
  entryRow("gemini", "flash", ["chat"]),
  entryRow("claude", "sonnet", ["chat", "imageInput"]),
  entryRow("deepseek", "ds-flash", ["chat"]),
]

const PLATFORM: Scope = { kind: "platform" }
const RESELLER_A: Scope = { kind: "reseller", userId: "10", tenantId: "7" }
const RESELLER_B: Scope = { kind: "reseller", userId: "20", tenantId: "8" }

const ENCRYPTED = { v: 1, kid: "k1", iv: "iv", text: "cipher", tag: "tag" }
const tokenPrice = {
  type: "token",
  inputMicroUsdPer1M: 150_000,
  outputMicroUsdPer1M: 600_000,
} as const

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "1",
  userId: "10",
  provider: "openai",
  secret: ENCRYPTED,
  isActive: false,
  models: [],
  disabledModels: [],
  defaultModels: {},
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  repository.findByOwnerProvider.mockResolvedValue(undefined)
  entryRepository.consumeSuggestedDefaults.mockReset()
  encryptUtils.encryptObject.mockResolvedValue(ENCRYPTED)
  entryRows = [
    entryRow("openai", "gpt-mini", ["chat"], 0),
    entryRow("openai", "gpt-image", ["imageGenerate"], 1),
    entryRow("openai", "ada", ["embedding"], 2),
    entryRow("gemini", "flash", ["chat"]),
    entryRow("claude", "sonnet", ["chat", "imageInput"]),
    entryRow("deepseek", "ds-flash", ["chat"]),
  ]
  entryRepository.listByOwner.mockImplementation(async () => entryRows)
  entryRepository.listByOwnerProvider.mockImplementation(
    async ({ provider }: { provider: string }) =>
      entryRows.filter((entry) => entry.provider === provider),
  )
})

describe("scope", () => {
  test("a reseller writes only its own rows and its own tenant", async () => {
    await aiPlatformCredentialService.saveKey({
      scope: RESELLER_A,
      provider: "openai",
      apiKey: "sk-a",
    })
    expect(repository.upsertKey).toHaveBeenCalledWith(
      {
        userId: "10",
        provider: "openai",
        secret: ENCRYPTED,
      },
      expect.anything(),
    )

    tenantService.setAiCreditMarkup.mockResolvedValue(true)
    await aiPlatformCredentialService.setMarkup({
      scope: RESELLER_B,
      markupBps: 5000,
    })
    expect(tenantService.setAiCreditMarkup).toHaveBeenCalledWith("8", 5000)
  })

  test("the platform scope is the NULL owner and the root tenant", async () => {
    await aiPlatformCredentialService.saveKey({
      scope: PLATFORM,
      provider: "gemini",
      apiKey: "g-key",
    })
    expect(repository.upsertKey).toHaveBeenCalledWith(
      expect.objectContaining({ userId: null, provider: "gemini" }),
      expect.anything(),
    )
    expect(encryptUtils.encryptObject).toHaveBeenCalledWith(
      { apiKey: "g-key" },
      "platform-ai:gemini",
    )

    tenantService.setAiCreditMarkup.mockResolvedValue(true)
    await aiPlatformCredentialService.setMarkup({
      scope: PLATFORM,
      markupBps: 3000,
    })
    expect(tenantService.setAiCreditMarkup).toHaveBeenCalledWith("1", 3000)
  })

  test("listForScope reads only the scope's owner, never the key", async () => {
    repository.listByOwner.mockResolvedValue([
      row({
        isActive: true,
        models: [{ model: "gpt-mini", pricing: tokenPrice }],
      }),
    ])
    tenantService.findById.mockResolvedValue({
      id: "7",
      aiCreditMarkupBps: 4500,
    })

    const config = await aiPlatformCredentialService.listForScope(RESELLER_A)

    expect(repository.listByOwner).toHaveBeenCalledWith("10")
    expect(tenantService.findById).toHaveBeenCalledWith("7")
    expect(config.markupBps).toBe(4500)
    expect(config.providers.map((p) => p.provider)).toEqual([
      "openai",
      "gemini",
      "claude",
      "deepseek",
    ])
    expect(config.providers[0]).toMatchObject({
      hasKey: true,
      isActive: true,
      models: [{ model: "gpt-mini", pricing: tokenPrice }],
    })
    expect(config.providers[1]).toMatchObject({
      hasKey: false,
      isActive: false,
    })
    expect(JSON.stringify(config)).not.toContain("cipher")
    expect(encryptUtils.decryptObject).not.toHaveBeenCalled()
  })

  test("an unknown tenant is refused", async () => {
    tenantService.setAiCreditMarkup.mockResolvedValue(false)
    await expect(
      aiPlatformCredentialService.setMarkup({
        scope: RESELLER_A,
        markupBps: 1,
      }),
    ).rejects.toMatchObject({ reason: "tenantNotFound" })
  })

  test("a markup outside 0–100000 bps is refused before writing", async () => {
    await expect(
      aiPlatformCredentialService.setMarkup({
        scope: PLATFORM,
        markupBps: 100_001,
      }),
    ).rejects.toThrow()
    await expect(
      aiPlatformCredentialService.setMarkup({
        scope: PLATFORM,
        markupBps: 1.5,
      }),
    ).rejects.toThrow()
    expect(tenantService.setAiCreditMarkup).not.toHaveBeenCalled()
  })
})

describe("setActiveProvider", () => {
  test("refused while the provider has no enabled chat model", async () => {
    repository.findByOwnerProvider.mockResolvedValue(
      row({ provider: "claude", models: [] }),
    )
    await expect(
      aiPlatformCredentialService.setActiveProvider({
        expectedVersion: "missing",
        expectedActive: false,
        scope: PLATFORM,
        provider: "claude",
      }),
    ).rejects.toMatchObject({ reason: "noChatModel" })
    expect(repository.setActive).not.toHaveBeenCalled()
  })

  test("refused when only a non-chat model is enabled", async () => {
    repository.findByOwnerProvider.mockResolvedValue(
      row({
        models: [
          {
            model: "ada",
            pricing: { type: "embedding", inputMicroUsdPer1M: 100_000 },
          },
        ],
      }),
    )
    await expect(
      aiPlatformCredentialService.setActiveProvider({
        scope: PLATFORM,
        provider: "openai",
      }),
    ).rejects.toBeInstanceOf(AiPlatformError)
  })

  test("refused without a key", async () => {
    repository.findByOwnerProvider.mockResolvedValue(undefined)
    await expect(
      aiPlatformCredentialService.setActiveProvider({
        scope: PLATFORM,
        provider: "openai",
      }),
    ).rejects.toMatchObject({ reason: "keyNotFound" })
  })

  test("refused while the row has prices but no key", async () => {
    repository.findByOwnerProvider.mockResolvedValue(row({ secret: null }))
    await expect(
      aiPlatformCredentialService.setActiveProvider({
        scope: PLATFORM,
        provider: "openai",
      }),
    ).rejects.toMatchObject({ reason: "keyNotFound" })
  })

  test("activates the provider for the owner", async () => {
    repository.findByOwnerProvider.mockResolvedValue(
      row({ models: [{ model: "gpt-mini", pricing: tokenPrice }] }),
    )
    repository.setActive.mockResolvedValue(row({ isActive: true }))
    await aiPlatformCredentialService.setActiveProvider({
      scope: RESELLER_A,
      provider: "openai",
    })
    expect(repository.setActive).toHaveBeenCalledWith(
      {
        userId: "10",
        provider: "openai",
      },
      expect.anything(),
    )
  })
})

describe("saveModels", () => {
  test("an incompatible legacy unit can be turned off but never re-enabled", async () => {
    const invalid = { model: "ada", pricing: tokenPrice }
    repository.findByOwnerProvider.mockResolvedValue(row({ models: [invalid] }))
    await saveModels({
      scope: RESELLER_A,
      provider: "openai",
      models: [],
      disabledModels: [invalid],
    })
    expect(repository.saveModels).toHaveBeenCalledWith(
      expect.objectContaining({ models: [], disabledModels: [invalid] }),
      expect.anything(),
    )
    await expect(
      saveModels({ scope: RESELLER_A, provider: "openai", models: [invalid] }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    expect(repository.saveModels).toHaveBeenCalledOnce()
  })

  test("a second tab cannot overwrite a changed price with its old draft", async () => {
    const original = row({
      models: [{ model: "gpt-mini", pricing: tokenPrice }],
    })
    repository.listByOwner.mockResolvedValue([original])
    tenantService.findById.mockResolvedValue({ aiCreditMarkupBps: 3000 })
    const config = await aiPlatformCredentialService.listForScope(RESELLER_A)
    repository.findByOwnerProvider.mockResolvedValue({
      ...original,
      models: [
        {
          model: "gpt-mini",
          pricing: { ...tokenPrice, inputMicroUsdPer1M: 800_000 },
        },
      ],
    })
    await expect(
      aiPlatformCredentialService.saveModels({
        scope: RESELLER_A,
        provider: "openai",
        expectedVersion: config.providers[0].modelsVersion,
        models: [{ model: "gpt-mini", pricing: tokenPrice }],
      }),
    ).rejects.toMatchObject({ reason: "configurationChanged" })
    expect(repository.saveModels).not.toHaveBeenCalled()
  })

  test("rejects a model the owner does not list for the provider", async () => {
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "deepseek",
        models: [{ model: "gpt-mini", pricing: tokenPrice }],
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    expect(repository.saveModels).not.toHaveBeenCalled()
  })

  test("an embedding model needs an embedding price, and only it", async () => {
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "openai",
        models: [{ model: "ada", pricing: tokenPrice }],
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "openai",
        models: [
          {
            model: "gpt-mini",
            pricing: { type: "embedding", inputMicroUsdPer1M: 1 },
          },
        ],
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
  })

  test("the active provider cannot drop its last chat model", async () => {
    repository.findByOwnerProvider.mockResolvedValue(row({ isActive: true }))
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "openai",
        models: [
          {
            model: "gpt-image",
            pricing: { type: "perCall", microUsdPerCall: 40_000 },
          },
        ],
      }),
    ).rejects.toMatchObject({ reason: "noChatModel" })
  })

  test("the platform admin can enable paid Gemini embeddings", async () => {
    const model = "gemini-embedding-001"
    entryRows.push(entryRow("gemini", model, ["embedding"], 1))
    const models = [
      { model: "flash", pricing: tokenPrice },
      { model, pricing: { type: "embedding", inputMicroUsdPer1M: 150_000 } },
    ] as const
    repository.saveModels.mockResolvedValue(
      row({ userId: null, provider: "gemini", models }),
    )
    await saveModels({
      scope: PLATFORM,
      provider: "gemini",
      models: [...models],
    })
    expect(repository.saveModels).toHaveBeenCalledWith(
      expect.objectContaining({ userId: null, provider: "gemini", models }),
      expect.anything(),
    )
  })

  test("saves for the scope's owner", async () => {
    repository.findByOwnerProvider.mockResolvedValue(row({ userId: null }))
    repository.saveModels.mockResolvedValue(row())
    const models = [
      { model: "gpt-mini", pricing: tokenPrice },
      {
        model: "ada",
        pricing: { type: "embedding", inputMicroUsdPer1M: 100_000 },
      },
    ] as const
    await saveModels({
      scope: PLATFORM,
      provider: "openai",
      models: [...models],
    })
    expect(repository.saveModels).toHaveBeenCalledWith(
      {
        userId: null,
        provider: "openai",
        models,
        disabledModels: [],
        defaultModels: {},
      },
      expect.anything(),
    )
  })

  test("saves prices before any key exists, keeping switched-off prices", async () => {
    repository.findByOwnerProvider.mockResolvedValue(undefined)
    repository.saveModels.mockResolvedValue(row({ secret: null }))
    await saveModels({
      scope: PLATFORM,
      provider: "openai",
      models: [{ model: "gpt-mini", pricing: tokenPrice }],
      disabledModels: [{ model: "gpt-image", pricing: tokenPrice }],
      defaultModels: { chat: "gpt-mini" },
    })
    expect(repository.saveModels).toHaveBeenCalledWith(
      {
        userId: null,
        provider: "openai",
        models: [{ model: "gpt-mini", pricing: tokenPrice }],
        disabledModels: [{ model: "gpt-image", pricing: tokenPrice }],
        defaultModels: { chat: "gpt-mini" },
      },
      expect.anything(),
    )
  })

  test("a model cannot be both on and off", async () => {
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "openai",
        models: [{ model: "gpt-mini", pricing: tokenPrice }],
        disabledModels: [{ model: "gpt-mini", pricing: tokenPrice }],
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
  })

  test("a chosen default must be an enabled model of that capability", async () => {
    for (const defaultModels of [
      { chat: "gpt-big" }, // not enabled
      { embedding: "gpt-mini" }, // wrong capability
    ]) {
      await expect(
        saveModels({
          scope: PLATFORM,
          provider: "openai",
          models: [{ model: "gpt-mini", pricing: tokenPrice }],
          defaultModels,
        }),
      ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    }
    expect(repository.saveModels).not.toHaveBeenCalled()
  })

  test("rejects a negative price (zod)", async () => {
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "openai",
        models: [
          {
            model: "gpt-mini",
            pricing: { ...tokenPrice, inputMicroUsdPer1M: -1 },
          },
        ],
      }),
    ).rejects.toThrow()
  })
})

test("the admin can save retired models' automatic OFF state before deleting them", async () => {
  entryRows[0] = entryRow("openai", "gpt-mini", ["chat"], 0, {
    retirementDate: "2020-01-01",
  })
  repository.listByOwner.mockResolvedValue([
    row({ models: [{ model: "gpt-mini", pricing: tokenPrice }] }),
  ])
  tenantService.findById.mockResolvedValue({ id: "7", aiCreditMarkupBps: 3000 })
  const config = await aiPlatformCredentialService.listForScope(RESELLER_A)
  expect(config.providers[0]).toMatchObject({
    models: [],
    pendingDisabledModels: ["gpt-mini"],
    disabledModels: [{ model: "gpt-mini", pricing: tokenPrice }],
  })
})

describe("removeKey", () => {
  test("stale key removal is refused even for a replacement at the same timestamp", async () => {
    const saved = row({ isActive: true })
    repository.listByOwner.mockResolvedValue([saved])
    tenantService.findById.mockResolvedValue({ aiCreditMarkupBps: 0 })
    const config = await aiPlatformCredentialService.listForScope(RESELLER_A)
    repository.findByOwnerProvider.mockResolvedValue({
      ...saved,
      secret: { ...ENCRYPTED, iv: "other" },
    })
    await expect(
      aiPlatformCredentialService.removeKey({
        scope: RESELLER_A,
        provider: "openai",
        expectedActive: true,
        expectedVersion: config.providers[0].keyVersion,
      }),
    ).rejects.toMatchObject({ reason: "configurationChanged" })
    expect(repository.remove).not.toHaveBeenCalled()
  })
  test("removes the matching key for the scope owner", async () => {
    const saved = row()
    tenantService.findById.mockResolvedValue({ aiCreditMarkupBps: 0 })
    repository.listByOwner.mockResolvedValue([saved])
    repository.findByOwnerProvider.mockResolvedValue(saved)
    const config = await aiPlatformCredentialService.listForScope(RESELLER_A)
    repository.remove.mockResolvedValue(saved)
    await aiPlatformCredentialService.removeKey({
      expectedActive: false,
      expectedVersion: config.providers[0].keyVersion,
      scope: RESELLER_A,
      provider: "openai",
    })
    expect(repository.remove).toHaveBeenCalledWith(
      {
        userId: "10",
        provider: "openai",
        expectedActive: false,
        expectedSecret: saved.secret,
      },
      expect.anything(),
    )
  })

  test("removing a missing key is refused", async () => {
    repository.remove.mockResolvedValue(undefined)
    await expect(
      aiPlatformCredentialService.removeKey({
        expectedVersion: "missing",
        expectedActive: false,
        scope: PLATFORM,
        provider: "claude",
      }),
    ).rejects.toMatchObject({ reason: "keyNotFound" })
  })
})

describe("decryptSecret", () => {
  test("decrypts with the owner + provider AAD", async () => {
    encryptUtils.decryptObject.mockResolvedValue({ apiKey: "sk" })
    await expect(
      aiPlatformCredentialService.decryptSecret(row({ provider: "claude" })),
    ).resolves.toEqual({ apiKey: "sk" })
    expect(encryptUtils.decryptObject).toHaveBeenCalledWith(
      ENCRYPTED,
      expect.anything(),
      "user-ai:10:claude",
    )
  })
})

describe("removed models", () => {
  test("soft-deletes within the caller scope and keeps them out of enabled prices", async () => {
    repository.findByOwnerProvider.mockResolvedValue(row())
    await saveModels({
      scope: RESELLER_A,
      provider: "openai",
      models: [],
      removedModels: ["gpt-mini"],
    })
    expect(entryRepository.softDelete).toHaveBeenCalledWith(
      { userId: "10", provider: "openai", models: ["gpt-mini"] },
      expect.anything(),
    )
    expect(repository.saveModels).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "10",
        models: [],
        disabledModels: [],
      }),
      expect.anything(),
    )
  })
  test("rejects removed models that are enabled or have retained prices", async () => {
    for (const prices of [
      { models: [{ model: "gpt-mini", pricing: tokenPrice }] },
      {
        models: [],
        disabledModels: [{ model: "gpt-mini", pricing: tokenPrice }],
      },
    ]) {
      await expect(
        saveModels({
          scope: PLATFORM,
          provider: "openai",
          ...prices,
          removedModels: ["gpt-mini"],
        }),
      ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    }
    expect(repository.saveModels).not.toHaveBeenCalled()
    expect(entryRepository.softDelete).not.toHaveBeenCalled()
  })
  test("removing the active provider's last chat model is refused", async () => {
    repository.findByOwnerProvider.mockResolvedValue(row({ isActive: true }))
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "openai",
        models: [],
        removedModels: ["gpt-mini"],
      }),
    ).rejects.toMatchObject({ reason: "noChatModel" })
    expect(repository.saveModels).not.toHaveBeenCalled()
  })
  test("a model the owner does not list cannot be deleted", async () => {
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "openai",
        models: [],
        removedModels: ["nope"],
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    expect(entryRepository.softDelete).not.toHaveBeenCalled()
  })
})

describe("editable model identity and order", () => {
  test("stores the new name and key in the caller scope even without prices", async () => {
    repository.findByOwnerProvider.mockResolvedValue(row())
    await saveModels({
      scope: RESELLER_A,
      provider: "openai",
      models: [],
      edits: [
        { model: "gpt-mini", name: "Custom name", providerModel: "gpt-new" },
      ],
    })
    expect(entryRepository.updateIdentity).toHaveBeenCalledWith(
      {
        userId: "10",
        provider: "openai",
        model: "gpt-mini",
        name: "Custom name",
        providerModel: "gpt-new",
      },
      expect.anything(),
    )
    expect(repository.saveModels).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "10", models: [] }),
      expect.anything(),
    )
  })
  test("writes the new order of the models", async () => {
    repository.findByOwnerProvider.mockResolvedValue(row())
    await saveModels({
      scope: PLATFORM,
      provider: "openai",
      models: [],
      order: ["ada", "gpt-mini"],
    })
    expect(entryRepository.setPositions).toHaveBeenCalledWith(
      {
        userId: null,
        provider: "openai",
        positions: { ada: 0, "gpt-mini": 1, "gpt-image": 2 },
      },
      expect.anything(),
    )
  })
  test("rejects a changed embedding key to preserve vector identity", async () => {
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "openai",
        models: [],
        edits: [
          { model: "ada", name: "Embedding", providerModel: "different" },
        ],
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    expect(repository.saveModels).not.toHaveBeenCalled()
  })
  test("refuses enabling a model that retires within 30 days", async () => {
    entryRows[0] = entryRow("openai", "gpt-mini", ["chat"], 0, {
      retirementDate: "2020-01-01",
    })
    await expect(
      saveModels({
        scope: PLATFORM,
        provider: "openai",
        models: [{ model: "gpt-mini", pricing: tokenPrice }],
      }),
    ).rejects.toMatchObject({ reason: "modelNotInCatalog" })
    expect(repository.saveModels).not.toHaveBeenCalled()
  })
})

describe("first-enable defaults and deletion guards", () => {
  test("selects a suggested default server-side on first enable and consumes its eligibility", async () => {
    entryRows[0] = entryRow("openai", "gpt-mini", ["chat"], 0, {
      suggestedDefaultFor: ["chat"],
    })
    await saveModels({
      scope: PLATFORM,
      provider: "openai",
      models: [{ model: "gpt-mini", pricing: tokenPrice }],
    })
    expect(repository.saveModels).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModels: { chat: "gpt-mini" } }),
      expect.anything(),
    )
    expect(entryRepository.consumeSuggestedDefaults).toHaveBeenCalledWith(
      { userId: null, provider: "openai", models: ["gpt-mini"] },
      expect.anything(),
    )
  })
  test("a suggestion does not replace a chosen default", async () => {
    entryRows.push(
      entryRow("openai", "other", ["chat"], 3, {
        suggestedDefaultFor: ["chat"],
      }),
    )
    await saveModels({
      scope: PLATFORM,
      provider: "openai",
      models: [
        { model: "gpt-mini", pricing: tokenPrice },
        { model: "other", pricing: tokenPrice },
      ],
      defaultModels: { chat: "gpt-mini" },
    })
    expect(repository.saveModels).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModels: { chat: "gpt-mini" } }),
      expect.anything(),
    )
    expect(entryRepository.consumeSuggestedDefaults).toHaveBeenCalledWith(
      expect.objectContaining({ models: ["gpt-mini", "other"] }),
      expect.anything(),
    )
  })
  test("a suggestion never takes over an already served capability", async () => {
    entryRows.push(
      entryRow("openai", "other", ["chat"], 3, {
        suggestedDefaultFor: ["chat"],
      }),
    )
    repository.findByOwnerProvider.mockResolvedValue(
      row({ models: [{ model: "gpt-mini", pricing: tokenPrice }] }),
    )
    await saveModels({
      scope: PLATFORM,
      provider: "openai",
      models: [
        { model: "gpt-mini", pricing: tokenPrice },
        { model: "other", pricing: tokenPrice },
      ],
    })
    expect(repository.saveModels).toHaveBeenCalledWith(
      expect.objectContaining({ defaultModels: {} }),
      expect.anything(),
    )
  })
  test("enabling a previously consumed suggestion does not set an explicit default again", async () => {
    entryRows[0] = entryRow("openai", "gpt-mini", ["chat"], 0, {
      suggestedDefaultFor: ["chat"],
    })
    entryRepository.consumeSuggestedDefaults.mockImplementation(
      ({ models }: { models: string[] }) => {
        entryRows = entryRows.map((entry) =>
          models.includes(entry.modelKey)
            ? { ...entry, suggestedDefaultFor: [] }
            : entry,
        )
      },
    )
    const input = {
      scope: PLATFORM,
      provider: "openai" as const,
      models: [{ model: "gpt-mini", pricing: tokenPrice }],
    }
    await saveModels(input)
    await saveModels({ ...input, models: [] })
    await saveModels(input)
    expect(repository.saveModels).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultModels: {} }),
      expect.anything(),
    )
  })
  test("turning off and deleting a persisted enabled/default model in one save is refused", async () => {
    for (const saved of [
      row({ models: [{ model: "gpt-mini", pricing: tokenPrice }] }),
      row({ defaultModels: { chat: "gpt-mini" } }),
    ]) {
      repository.findByOwnerProvider.mockResolvedValue(saved)
      await expect(
        saveModels({
          scope: RESELLER_A,
          provider: "openai",
          models: [],
          removedModels: ["gpt-mini"],
        }),
      ).rejects.toMatchObject({ reason: "modelInUse" })
    }
    expect(entryRepository.softDelete).not.toHaveBeenCalled()
    expect(repository.saveModels).not.toHaveBeenCalled()
  })
})

describe("account AI Credit provider availability", () => {
  beforeEach(() => {
    repository.findActiveProviderByOwner.mockReset()
    tenantService.findById.mockReset()
  })

  test.each([
    "openai",
    "gemini",
    "claude",
    "deepseek",
  ])("root uses the platform provider %s without reading a reseller", async (provider) => {
    repository.findActiveProviderByOwner.mockResolvedValue(provider)
    await expect(
      aiPlatformCredentialService.hasActiveProvider("1"),
    ).resolves.toBe(true)
    expect(
      repository.findActiveProviderByOwner,
    ).toHaveBeenCalledExactlyOnceWith(null)
    expect(tenantService.findById).not.toHaveBeenCalled()
    expect(encryptUtils.decryptObject).not.toHaveBeenCalled()
    expect(entryRepository.listByOwnerProvider).not.toHaveBeenCalled()
  })

  test.each([
    "7",
    "8",
  ])("white-label tenant %s uses only its owner's provider", async (tenantId) => {
    tenantService.findById.mockResolvedValue({
      id: tenantId,
      ownerId: `owner-${tenantId}`,
    })
    repository.findActiveProviderByOwner.mockImplementation(async (owner) =>
      owner === `owner-${tenantId}` ? "openai" : undefined,
    )
    await expect(
      aiPlatformCredentialService.hasActiveProvider(tenantId),
    ).resolves.toBe(true)
    expect(tenantService.findById).toHaveBeenCalledWith(tenantId)
    expect(
      repository.findActiveProviderByOwner,
    ).toHaveBeenCalledExactlyOnceWith(`owner-${tenantId}`)
  })

  test("an inactive white-label provider never falls back to an active root provider", async () => {
    tenantService.findById.mockResolvedValue({ id: "7", ownerId: "owner-7" })
    repository.findActiveProviderByOwner.mockImplementation(async (owner) =>
      owner === null ? "openai" : undefined,
    )
    await expect(
      aiPlatformCredentialService.hasActiveProvider("7"),
    ).resolves.toBe(false)
    expect(
      repository.findActiveProviderByOwner,
    ).toHaveBeenCalledExactlyOnceWith("owner-7")
  })

  test.each([
    undefined,
    { id: "7", ownerId: null },
  ])("a missing tenant or owner fails closed (%j)", async (tenant) => {
    tenantService.findById.mockResolvedValue(tenant)
    await expect(
      aiPlatformCredentialService.hasActiveProvider("7"),
    ).resolves.toBe(false)
    expect(repository.findActiveProviderByOwner).not.toHaveBeenCalled()
  })

  test.each([
    undefined,
    "unknown-provider",
  ])("missing or unsupported platform provider is unavailable (%s)", async (provider) => {
    repository.findActiveProviderByOwner.mockResolvedValue(provider)
    await expect(
      aiPlatformCredentialService.hasActiveProvider("1"),
    ).resolves.toBe(false)
  })
})

describe("deactivateProvider", () => {
  const prepare = async (scope: Scope = RESELLER_A) => {
    const saved = row({ isActive: true })
    repository.listByOwner.mockResolvedValue([saved])
    repository.findByOwnerProvider.mockResolvedValue(saved)
    repository.deactivate.mockResolvedValue(true)
    tenantService.findById.mockResolvedValue({ id: "7", aiCreditMarkupBps: 0 })
    const config = await aiPlatformCredentialService.listForScope(scope)
    return { saved, expectedVersion: config.providers[0].keyVersion }
  }
  test.each([
    [PLATFORM, null],
    [RESELLER_A, "10"],
    [RESELLER_B, "20"],
  ] as const)("deactivates only the scope owner, retaining credentials and models (%j)", async (scope, userId) => {
    const { expectedVersion } = await prepare(scope)
    await aiPlatformCredentialService.deactivateProvider({
      scope,
      provider: "openai",
      expectedVersion,
    })
    expect(entryRepository.lockOwner).toHaveBeenCalledWith(
      userId,
      expect.anything(),
    )
    expect(repository.findByOwnerProvider).toHaveBeenCalledWith(
      { userId, provider: "openai" },
      expect.anything(),
    )
    expect(entryRepository.lockOwner.mock.invocationCallOrder[0]).toBeLessThan(
      repository.findByOwnerProvider.mock.invocationCallOrder[0],
    )
    expect(repository.deactivate).toHaveBeenCalledExactlyOnceWith(
      { userId, provider: "openai" },
      expect.anything(),
    )
    expect(repository.remove).not.toHaveBeenCalled()
    expect(repository.upsertKey).not.toHaveBeenCalled()
    expect(repository.saveModels).not.toHaveBeenCalled()
  })
  test.each([
    "key replaced",
    "provider switched",
    "provider reactivated",
  ])("refuses a stale confirmation after %s", async (change) => {
    const { saved, expectedVersion } = await prepare()
    repository.findByOwnerProvider.mockResolvedValue({
      ...saved,
      ...(change === "key replaced"
        ? { secret: { ...ENCRYPTED, iv: "replacement" } }
        : {}),
      ...(change === "provider switched" ? { isActive: false } : {}),
      ...(change === "provider reactivated"
        ? { updatedAt: new Date(saved.updatedAt.getTime() + 1) }
        : {}),
    })
    await expect(
      aiPlatformCredentialService.deactivateProvider({
        scope: RESELLER_A,
        provider: "openai",
        expectedVersion,
      }),
    ).rejects.toMatchObject({ reason: "configurationChanged" })
    expect(repository.deactivate).not.toHaveBeenCalled()
  })
  test("refuses a provider without a key", async () => {
    repository.findByOwnerProvider.mockResolvedValue(row({ secret: null }))
    await expect(
      aiPlatformCredentialService.deactivateProvider({
        scope: PLATFORM,
        provider: "openai",
        expectedVersion: "a".repeat(64),
      }),
    ).rejects.toMatchObject({ reason: "keyNotFound" })
    expect(repository.deactivate).not.toHaveBeenCalled()
  })
  test("does not report success if the active row changed before the write", async () => {
    const { expectedVersion } = await prepare()
    repository.deactivate.mockResolvedValue(false)
    await expect(
      aiPlatformCredentialService.deactivateProvider({
        scope: RESELLER_A,
        provider: "openai",
        expectedVersion,
      }),
    ).rejects.toMatchObject({ reason: "configurationChanged" })
  })
})
