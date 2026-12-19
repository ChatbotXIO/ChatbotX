import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { APICallError, embed, wrapEmbeddingModel } from "ai"
import { MockEmbeddingModelV4 } from "ai/test"
import { beforeEach, describe, expect, test, vi } from "vitest"

const logger = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))
vi.mock("../src/logger", () => ({ logger }))

const resolvePlatformGrant = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/business/ai-platform/runtime", async () => {
  const client = await import("@chatbotx.io/business/ai-platform/client")
  return {
    ...client,
    resolvePlatformGrant,
    aiPlatformCreditService: { assertCanStart: vi.fn(), charge: vi.fn() },
  }
})

const {
  createPlatformEmbeddingMiddleware,
  createPlatformEmbeddingModel,
  PLATFORM_EMBEDDING_DIMENSIONS,
} = await import("../src/server/platform/embedding")

type Catalog =
  import("@chatbotx.io/business/ai-platform/client").PlatformAiCatalog

const catalog: Catalog = {
  openai: { chat: ["gpt-mini"], embedding: ["text-embedding-ada-002"] },
  gemini: { chat: ["flash"], embedding: ["gemini-embedding-001"] },
  claude: { chat: ["sonnet"] },
  deepseek: { chat: ["ds-flash"] },
}

const LEAKED_KEY = /sk-live-secret/
const context = { workspaceId: "ws-1", provider: "openai", model: "m" }

const billing = () => ({
  assertCanStart: vi.fn().mockResolvedValue(undefined),
  charge: vi.fn().mockResolvedValue(undefined),
})

const vector = (dimensions: number) =>
  Array.from({ length: dimensions }, () => 0.01)

const embedResult = (dimensions = PLATFORM_EMBEDDING_DIMENSIONS) => ({
  embeddings: [vector(dimensions)],
  usage: { tokens: 42 },
  warnings: [],
})

const grant = (provider: string, models: string[]) => {
  const value = {
    workspaceId: "ws-1",
    ownerId: "a",
    tenantId: "1",
    provider,
    markupBps: 3000,
    free: false,
    models: models.map((model) => ({
      model,
      pricing: { type: "embedding" as const, inputMicroUsdPer1M: 100_000 },
    })),
    modelEntries: [],
    defaultModels: {},
    catalog,
  }
  Object.defineProperty(value, "apiKey", { value: "sk-test" })
  return value
}

const embeddingModel = (doEmbed: () => Promise<unknown>) => {
  const fake = billing()
  const model = wrapEmbeddingModel({
    model: new MockEmbeddingModelV4({ doEmbed: doEmbed as never }),
    middleware: createPlatformEmbeddingMiddleware({ billing: fake, context }),
  })
  return { model, fake }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("createPlatformEmbeddingMiddleware", () => {
  test("a successful call is charged by the input tokens the provider reported", async () => {
    const { model, fake } = embeddingModel(() => Promise.resolve(embedResult()))

    const { embedding } = await embed({ model, value: "hello" })

    expect(embedding).toHaveLength(PLATFORM_EMBEDDING_DIMENSIONS)
    expect(fake.assertCanStart).toHaveBeenCalledTimes(1)
    expect(fake.charge).toHaveBeenCalledWith({ inputTokens: 42 })
  })

  test("a vector that is not 1536 wide is refused and never charged", async () => {
    const { model, fake } = embeddingModel(() =>
      Promise.resolve(embedResult(3072)),
    )

    const error = await embed({ model, value: "hello" }).catch(
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(AiPlatformError)
    expect((error as AiPlatformError).message).toContain("3072")
    expect(fake.charge).not.toHaveBeenCalled()
  })

  test("no credits left: the provider is never called", async () => {
    const doEmbed = vi.fn(() => Promise.resolve(embedResult()))
    const { model, fake } = embeddingModel(doEmbed)
    fake.assertCanStart.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )

    await expect(embed({ model, value: "hello" })).rejects.toMatchObject({
      reason: "creditsExhausted",
    })
    expect(doEmbed).not.toHaveBeenCalled()
    expect(fake.charge).not.toHaveBeenCalled()
  })

  test("a provider error is masked and not charged", async () => {
    const { model, fake } = embeddingModel(() =>
      Promise.reject(
        new APICallError({
          message: "Incorrect API key provided: sk-live-secret",
          url: "https://api.openai.com/v1/embeddings?key=sk-live-secret",
          requestBodyValues: { apiKey: "sk-live-secret" },
          statusCode: 401,
          responseBody:
            '{"error":{"message":"sk-live-secret","code":"invalid_api_key"}}',
          isRetryable: false,
        }),
      ),
    )

    const error = await embed({ model, value: "hello", maxRetries: 0 }).catch(
      (caught: unknown) => caught,
    )

    expect(JSON.stringify(error)).not.toMatch(LEAKED_KEY)
    expect(String((error as Error).message)).not.toMatch(LEAKED_KEY)
    expect(fake.charge).not.toHaveBeenCalled()
  })
})

describe("createPlatformEmbeddingModel", () => {
  test("OpenAI embeds with its enabled embedding model", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("openai", ["gpt-mini", "text-embedding-ada-002"]),
    })

    const result = await createPlatformEmbeddingModel({
      workspaceId: "ws-1",
      modelId: "text-embedding-ada-002",
      catalog,
    })

    expect(result).toMatchObject({
      modelId: "text-embedding-ada-002",
      provider: "openai",
    })
    expect(typeof result.model).toBe("object")
  })

  test("Claude cannot embed: capabilityUnavailable", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("claude", ["sonnet"]),
    })

    await expect(
      createPlatformEmbeddingModel({ workspaceId: "ws-1", catalog }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
  })

  test("the embedding model not enabled: capabilityUnavailable", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("gemini", ["flash"]),
    })

    await expect(
      createPlatformEmbeddingModel({ workspaceId: "ws-1", catalog }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
  })

  test("a refused grant is passed on", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: false,
      reason: "workspaceDisabled",
    })

    await expect(
      createPlatformEmbeddingModel({ workspaceId: "ws-1", catalog }),
    ).rejects.toMatchObject({ reason: "workspaceDisabled" })
  })
})
