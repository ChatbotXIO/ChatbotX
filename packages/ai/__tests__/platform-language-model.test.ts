import { beforeEach, describe, expect, test, vi } from "vitest"

const resolvePlatformGrant = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/business/ai-platform/runtime", async () => {
  const client = await import("@chatbotx.io/business/ai-platform/client")
  return {
    ...client,
    resolvePlatformGrant,
    aiPlatformCreditService: { assertCanStart: vi.fn(), charge: vi.fn() },
  }
})

const { createPlatformLanguageModel, resolvePlatformModelId } = await import(
  "../src/server/platform/language-model"
)
const { AiPlatformError } = await import(
  "@chatbotx.io/business/ai-platform/client"
)
type Catalog =
  import("@chatbotx.io/business/ai-platform/client").PlatformAiCatalog

const catalog: Catalog = {
  openai: {
    chat: ["gpt-big", "gpt-mini"],
    imageInput: ["gpt-mini"],
    fileInput: ["gpt-mini"],
  },
  gemini: { chat: ["flash"] },
  claude: { chat: ["sonnet"] },
  deepseek: { chat: ["ds-flash"] },
}

const price = {
  type: "token" as const,
  inputMicroUsdPer1M: 1,
  outputMicroUsdPer1M: 1,
}

const grant = (provider: string, models: string[]) => {
  const value = {
    workspaceId: "ws-1",
    ownerId: "a",
    tenantId: "1",
    provider,
    markupBps: 3000,
    free: false,
    models: models.map((model) => ({ model, pricing: price })),
    modelEntries: [],
    defaultModels: {},
    catalog,
  }
  Object.defineProperty(value, "apiKey", { value: "sk-test" })
  return value
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("resolvePlatformModelId", () => {
  const base = {
    catalog,
    provider: "openai" as const,
    capability: "chat" as const,
    enabledModels: ["gpt-mini", "gpt-big"],
  }

  test("empty = the capability's default (first enabled in catalog order)", () => {
    expect(resolvePlatformModelId({ ...base, requested: "" })).toBe("gpt-big")
  })

  test("a model the admin still enables is kept", () => {
    expect(resolvePlatformModelId({ ...base, requested: "gpt-mini" })).toBe(
      "gpt-mini",
    )
  })

  test("a model no longer enabled falls back to the default", () => {
    expect(
      resolvePlatformModelId({
        ...base,
        enabledModels: ["gpt-mini"],
        requested: "gpt-big",
      }),
    ).toBe("gpt-mini")
  })

  test("a model without the capability falls back to one that has it", () => {
    expect(
      resolvePlatformModelId({
        ...base,
        capability: "imageInput",
        requested: "gpt-big",
      }),
    ).toBe("gpt-mini")
  })
})

describe("createPlatformLanguageModel", () => {
  test("sends the overridden provider key while keeping the stable id for billing/defaults", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: {
        ...grant("openai", ["gpt-mini"]),
        apiKey: "sk-test",
        modelEntries: [
          { model: "gpt-mini", providerModel: "provider-new-model" },
        ],
      },
    })
    const result = await createPlatformLanguageModel({
      workspaceId: "ws-1",
      step: { stepType: "aiGenerateText" },
      modelId: "gpt-mini",
    })
    expect(result.modelId).toBe("gpt-mini")
    expect(result.model.modelId).toBe("provider-new-model")
  })
  test("a grant refusal becomes an AiPlatformError with its reason", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: false,
      reason: "workspaceDisabled",
    })

    const error = await createPlatformLanguageModel({
      workspaceId: "ws-1",
      step: { stepType: "aiGenerateText" },
    }).catch((e) => e)

    expect(error).toBeInstanceOf(AiPlatformError)
    expect(error.reason).toBe("workspaceDisabled")
  })

  test("reading an image while DeepSeek is active is capabilityUnavailable", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("deepseek", ["ds-flash"]),
    })

    await expect(
      createPlatformLanguageModel({
        workspaceId: "ws-1",
        step: { stepType: "aiAnalyzeImage" },
      }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
  })

  test("builds the provider model with the default when the step names none", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("openai", ["gpt-mini"]),
    })

    const result = await createPlatformLanguageModel({
      workspaceId: "ws-1",
      step: { stepType: "aiGenerateText" },
      modelId: "",
    })

    expect(result).toMatchObject({ modelId: "gpt-mini", provider: "openai" })
    expect(typeof result.model).toBe("object")
  })
})
