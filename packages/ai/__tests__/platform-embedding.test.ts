import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { APICallError, embed, embedMany, wrapEmbeddingModel } from "ai"
import { MockEmbeddingModelV4 } from "ai/test"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import {
  billing,
  grantFor,
  resolvePlatformGrant,
} from "./fixtures/platform-runtime"

const logger = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))
vi.mock("../src/logger", () => ({ logger }))

const {
  createPlatformEmbeddingMiddleware,
  createPlatformEmbeddingModel,
  PLATFORM_EMBEDDING_DIMENSIONS,
} = await import("../src/server/platform/embedding")
const { aiPlatformChargeService } = await import(
  "@chatbotx.io/business/ai-platform/runtime"
)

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

const vector = (dimensions: number) =>
  Array.from({ length: dimensions }, () => 0.01)

const embedResult = (dimensions = PLATFORM_EMBEDDING_DIMENSIONS) => ({
  embeddings: [vector(dimensions)],
  usage: { tokens: 42 },
  warnings: [],
})

const grant = grantFor(catalog, {
  type: "embedding",
  inputMicroUsdPer1M: 100_000,
})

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

  test("a vector that is not 1536 wide is refused after metering verified provider usage", async () => {
    const { model, fake } = embeddingModel(() =>
      Promise.resolve(embedResult(3072)),
    )

    const error = await embed({ model, value: "hello" }).catch(
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(AiPlatformError)
    expect((error as AiPlatformError).message).toContain("3072")
    expect(fake.charge).toHaveBeenCalledWith({ inputTokens: 42 })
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

describe("Gemini platform embedding usage", () => {
  const modelId = "gemini-embedding-001"
  const response = { embedding: { values: vector(1536) } }
  const setup = async (free = false, inputMicroUsdPer1M = 150_000) => {
    const gemini = grantFor(catalog, { type: "embedding", inputMicroUsdPer1M })(
      "gemini",
      [modelId],
    )
    gemini.free = free
    resolvePlatformGrant.mockResolvedValue({ ok: true, grant: gemini })
    const fake = billing()
    vi.spyOn(aiPlatformChargeService, "forModel").mockReturnValue(fake)
    const fetcher = vi.fn()
    vi.stubGlobal("fetch", fetcher)
    const { model } = await createPlatformEmbeddingModel({
      workspaceId: "ws-1",
    })
    return { fake, fetcher, model }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test("prefers SDK usage over raw metadata and counting", async () => {
    const fake = billing()
    const fetcher = vi.fn()
    vi.stubGlobal("fetch", fetcher)
    const model = wrapEmbeddingModel({
      model: new MockEmbeddingModelV4({
        doEmbed: async () => ({
          ...embedResult(),
          response: { body: { usageMetadata: { promptTokenCount: 8 } } },
        }),
      }),
      middleware: createPlatformEmbeddingMiddleware({
        billing: fake,
        context: { ...context, provider: "gemini", model: modelId },
        geminiCountKey: "sk-test",
      }),
    })
    await embed({ model, value: "hello" })
    expect(fake.charge).toHaveBeenCalledExactlyOnceWith({ inputTokens: 42 })
    expect(fetcher).not.toHaveBeenCalled()
  })

  test("uses the raw Google count when the SDK omits usage", async () => {
    const { model, fetcher, fake } = await setup()
    fetcher.mockResolvedValueOnce(
      Response.json({
        ...response,
        usageMetadata: { promptTokenCount: 7 },
      }),
    )
    await embed({ model, value: "hello" })
    expect(fake.charge).toHaveBeenCalledExactlyOnceWith({ inputTokens: 7 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  test("counts the same text with the platform key and model when usage is absent", async () => {
    const { model, fetcher, fake } = await setup()
    fetcher
      .mockResolvedValueOnce(Response.json(response))
      .mockResolvedValueOnce(Response.json({ totalTokens: 2 }))
    const value = "Xin chào"
    const result = await embed({
      model,
      value,
      providerOptions: { google: { outputDimensionality: 1536 } },
    })
    expect(result.embedding).toHaveLength(1536)
    expect(result.usage.tokens).toBe(2)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher).toHaveBeenNthCalledWith(
      2,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:countTokens",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "x-goog-api-key": "sk-test" }),
        body: JSON.stringify({ contents: [{ parts: [{ text: value }] }] }),
        signal: expect.any(AbortSignal),
        redirect: "error",
      }),
    )
    expect(fake.charge).toHaveBeenCalledExactlyOnceWith({ inputTokens: 2 })
  })

  test.each([
    { free: true, rate: 150_000 },
    { free: false, rate: 0 },
  ])("skips counting for free=$free and rate=$rate", async ({ free, rate }) => {
    const { model, fetcher } = await setup(free, rate)
    fetcher.mockResolvedValueOnce(Response.json(response))
    await embed({ model, value: "hello" })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  test.each([
    { second: 3, total: 5 },
    { second: 2048, total: 2050 },
    { second: 2049, total: undefined },
    { second: -1, total: undefined },
    { second: 0.5, total: undefined },
    { second: "3", total: undefined },
  ])("settles a batch once with all valid counts or none ($second)", async ({
    second,
    total,
  }) => {
    const { model, fetcher, fake } = await setup()
    fetcher
      .mockResolvedValueOnce(
        Response.json({ embeddings: [response.embedding, response.embedding] }),
      )
      .mockResolvedValueOnce(Response.json({ totalTokens: 2 }))
      .mockResolvedValueOnce(Response.json({ totalTokens: second }))
    const result = await embedMany({ model, values: ["first", "second"] })
    expect(result.embeddings).toHaveLength(2)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerOutcome: "completed",
        usage: { inputTokens: total },
      }),
    )
  })

  test.each([
    "rate limit",
    "timeout",
    "invalid JSON",
  ])("keeps the vector on count failure (%s) without retrying or leaking errors", async (reason) => {
    const { model, fetcher, fake } = await setup()
    fetcher.mockResolvedValueOnce(Response.json(response))
    if (reason === "timeout") {
      fetcher.mockRejectedValueOnce(
        new DOMException("sk-live-secret", "TimeoutError"),
      )
    } else {
      fetcher.mockResolvedValueOnce(
        new Response("sk-live-secret", {
          status: reason === "rate limit" ? 429 : 200,
        }),
      )
    }
    const result = await embed({ model, value: "hello" })
    expect(result.embedding).toHaveLength(1536)
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        providerOutcome: "completed",
        usage: { inputTokens: undefined },
      }),
    )
    expect(
      JSON.stringify([
        result,
        fake.complete.mock.calls,
        logger.error.mock.calls,
      ]),
    ).not.toMatch(LEAKED_KEY)
  })

  test("a refused embedding never calls countTokens", async () => {
    const { model, fetcher, fake } = await setup()
    fetcher.mockResolvedValueOnce(
      Response.json(
        { error: { message: "denied", code: 403 } },
        { status: 403 },
      ),
    )
    await expect(
      embed({ model, value: "hello", maxRetries: 0 }),
    ).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(1)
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
      createPlatformEmbeddingModel({ workspaceId: "ws-1" }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
  })

  test("the embedding model not enabled: capabilityUnavailable", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("gemini", ["flash"]),
    })

    await expect(
      createPlatformEmbeddingModel({ workspaceId: "ws-1" }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
  })

  test("a refused grant is passed on", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: false,
      reason: "workspaceDisabled",
    })

    await expect(
      createPlatformEmbeddingModel({ workspaceId: "ws-1" }),
    ).rejects.toMatchObject({ reason: "workspaceDisabled" })
  })
})
