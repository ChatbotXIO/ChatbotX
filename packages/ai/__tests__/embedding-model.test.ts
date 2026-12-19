import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findFirstGemini: vi.fn(),
  findFirstOpenai: vi.fn(),
  geminiEmbedding: vi.fn(),
  openaiEmbedding: vi.fn(),
  getEmbeddingAvailability: vi.fn(),
  assertCanStart: vi.fn(),
  createPlatformEmbeddingModel: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: {
      integrationGeminiModel: { findFirst: mocks.findFirstGemini },
      integrationOpenaiModel: { findFirst: mocks.findFirstOpenai },
    },
  },
}))

vi.mock("@ai-sdk/google", () => ({
  createGoogle: () => ({ embedding: mocks.geminiEmbedding }),
}))

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: () => ({ embedding: mocks.openaiEmbedding }),
}))

vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiPlatformWorkspaceService: {
    getEmbeddingAvailability: mocks.getEmbeddingAvailability,
  },
}))

vi.mock("@chatbotx.io/business/ai-platform/runtime", async () => {
  const client = await import("@chatbotx.io/business/ai-platform/client")
  return {
    aiPlatformCreditService: { assertCanStart: mocks.assertCanStart },
    isAiPlatformError: client.isAiPlatformError,
  }
})

vi.mock("../src/server/platform/embedding", () => ({
  createPlatformEmbeddingModel: mocks.createPlatformEmbeddingModel,
}))

const { EmbeddingProviderNotConfiguredError, resolveEmbeddingModel } =
  await import("../src/server/embedding-model")
const { AiPlatformError } = await import(
  "@chatbotx.io/business/ai-platform/client"
)
const { embeddingModelOf } = await import("@chatbotx.io/database/partials")
const { platformAiSuggestedModels } = await import("../src/models")

const own = (provider: "openai" | "gemini") => ({
  kind: "own",
  provider,
  model: embeddingModelOf[provider],
  modelKey: `${provider}:${embeddingModelOf[provider]}`,
})

const platform = {
  kind: "aiPlatform",
  provider: "gemini",
  model: "gemini-embedding-001",
  modelKey: "gemini:gemini-embedding-001",
  free: false,
  ownerId: "owner-1",
} as const

describe("resolveEmbeddingModel", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getEmbeddingAvailability.mockResolvedValue(own("gemini"))
    mocks.findFirstGemini.mockResolvedValue({
      auth: { authType: "secretText", secretText: "gemini-key" },
    })
    mocks.geminiEmbedding.mockReturnValue("gemini-embedding-model")
    mocks.assertCanStart.mockResolvedValue(undefined)
    mocks.createPlatformEmbeddingModel.mockResolvedValue({
      model: "platform-embedding-model",
      modelId: "gemini-embedding-001",
      provider: "gemini",
    })
  })

  test("resolves the workspace's own Gemini key", async () => {
    await expect(resolveEmbeddingModel("workspace-1")).resolves.toEqual({
      model: "gemini-embedding-model",
      modelId: "gemini-embedding-001",
      provider: "gemini",
      modelKey: "gemini:gemini-embedding-001",
      source: "own",
    })

    expect(mocks.geminiEmbedding).toHaveBeenCalledWith("gemini-embedding-001")
    expect(mocks.openaiEmbedding).not.toHaveBeenCalled()
    expect(mocks.createPlatformEmbeddingModel).not.toHaveBeenCalled()
  })

  test("keeps OpenAI embeddings on ada-002 after expanding the catalog", async () => {
    mocks.getEmbeddingAvailability.mockResolvedValue(own("openai"))
    mocks.findFirstOpenai.mockResolvedValue({
      auth: { authType: "secretText", secretText: "openai-key" },
    })
    mocks.openaiEmbedding.mockReturnValue("openai-embedding-model")

    await expect(resolveEmbeddingModel("workspace-1")).resolves.toEqual({
      model: "openai-embedding-model",
      modelId: "text-embedding-ada-002",
      provider: "openai",
      modelKey: "openai:text-embedding-ada-002",
      source: "own",
    })
    expect(mocks.openaiEmbedding).toHaveBeenCalledWith("text-embedding-ada-002")
    expect(mocks.geminiEmbedding).not.toHaveBeenCalled()
  })

  test("an own key with no usable secret is not configured", async () => {
    mocks.findFirstGemini.mockResolvedValue({ auth: {} })

    await expect(resolveEmbeddingModel("workspace-1")).rejects.toBeInstanceOf(
      EmbeddingProviderNotConfiguredError,
    )
  })

  test("AI Platform builds the charged platform model with the same key as an own key", async () => {
    mocks.getEmbeddingAvailability.mockResolvedValue(platform)

    await expect(resolveEmbeddingModel("workspace-1")).resolves.toEqual({
      model: "platform-embedding-model",
      modelId: "gemini-embedding-001",
      provider: "gemini",
      modelKey: "gemini:gemini-embedding-001",
      source: "aiPlatform",
    })
    expect(mocks.createPlatformEmbeddingModel).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      modelId: "gemini-embedding-001",
    })
    // Credits are checked per call by the wrapped model, not here.
    expect(mocks.assertCanStart).not.toHaveBeenCalled()
  })

  test("requireCredits refuses an owner without credits up front", async () => {
    mocks.getEmbeddingAvailability.mockResolvedValue(platform)
    mocks.assertCanStart.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )

    const error = await resolveEmbeddingModel("workspace-1", {
      requireCredits: true,
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(AiPlatformError)
    expect((error as InstanceType<typeof AiPlatformError>).reason).toBe(
      "creditsExhausted",
    )
    expect(mocks.assertCanStart).toHaveBeenCalledWith(platform)
  })

  test("a lasting AI Platform refusal reads as no embedding provider", async () => {
    mocks.getEmbeddingAvailability.mockResolvedValue(platform)
    mocks.createPlatformEmbeddingModel.mockRejectedValue(
      new AiPlatformError("credentialUnreadable"),
    )

    await expect(resolveEmbeddingModel("workspace-1")).rejects.toBeInstanceOf(
      EmbeddingProviderNotConfiguredError,
    )
  })

  test("nothing can embed", async () => {
    mocks.getEmbeddingAvailability.mockResolvedValue({ kind: "none" })

    await expect(resolveEmbeddingModel("workspace-1")).rejects.toBeInstanceOf(
      EmbeddingProviderNotConfiguredError,
    )
  })

  test("the AI Platform suggests exactly the embedding model an own key uses", () => {
    const embeddings = (provider: keyof typeof platformAiSuggestedModels) =>
      platformAiSuggestedModels[provider]
        .filter((suggestion) => suggestion.capabilities.includes("embedding"))
        .map((suggestion) => suggestion.model)
    expect(embeddings("openai")).toEqual([embeddingModelOf.openai])
    expect(embeddings("gemini")).toEqual([embeddingModelOf.gemini])
    expect(embeddings("claude")).toEqual([])
    expect(embeddings("deepseek")).toEqual([])
  })
})
