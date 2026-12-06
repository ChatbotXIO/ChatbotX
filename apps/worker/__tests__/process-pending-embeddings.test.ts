import { APICallError } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { processPendingEmbedding } from "../src/ai-agent/handlers/process-pending-embeddings"

const mocks = vi.hoisted(() => ({
  embed: vi.fn(),
  findOrFail: vi.fn(),
  isInvalidApiKeyError: vi.fn(),
  loggerError: vi.fn(),
  logProviderError: vi.fn(),
  markEmbeddingFailed: vi.fn(),
  resolveEmbeddingModel: vi.fn(),
  update: vi.fn(),
}))

vi.mock("@chatbotx.io/ai", () => ({
  isInvalidApiKeyError: mocks.isInvalidApiKeyError,
}))

vi.mock("@chatbotx.io/business", () => ({
  aiFileService: { markEmbeddingFailed: mocks.markEmbeddingFailed },
}))

vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: mocks.logProviderError,
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: { update: mocks.update },
  eq: vi.fn(),
  findOrFail: mocks.findOrFail,
}))

vi.mock("@chatbotx.io/database/partials", () => ({
  aiEmbeddingStatuses: { enum: { success: "success" } },
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  aiEmbeddingModel: {},
}))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  embed: mocks.embed,
}))

vi.mock("../src/ai-agent/lib/embedding-model", () => ({
  resolveEmbeddingModel: mocks.resolveEmbeddingModel,
}))

vi.mock("universal-error-normalizer", () => ({
  normalizeError: (error: unknown) => error,
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: mocks.loggerError },
}))

describe("processPendingEmbedding", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findOrFail.mockResolvedValue({
      content: "knowledge chunk",
      id: "embedding-1",
      status: "pending",
      workspaceId: "workspace-1",
    })
    mocks.isInvalidApiKeyError.mockReturnValue(false)
  })

  test("logs and marks the chunk failed without throwing when its provider is unavailable", async () => {
    const providerError = new Error("embedding provider unavailable")
    mocks.resolveEmbeddingModel.mockRejectedValue(providerError)

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.loggerError).toHaveBeenCalledWith(
      { err: providerError },
      "processPendingEmbedding item failed for embeddingId: embedding-1",
    )
    expect(mocks.markEmbeddingFailed).toHaveBeenCalledWith({
      embeddingId: "embedding-1",
      workspaceId: "workspace-1",
    })
  })

  test("does nothing for a duplicate job whose chunk is already embedded", async () => {
    mocks.findOrFail.mockResolvedValue({
      content: "knowledge chunk",
      id: "embedding-1",
      status: "success",
      workspaceId: "workspace-1",
    })

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.resolveEmbeddingModel).not.toHaveBeenCalled()
    expect(mocks.embed).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test("records an Error Log and does not throw when the key is rejected", async () => {
    const keyError = new APICallError({
      message: "Incorrect API key provided",
      url: "https://api.openai.com/v1/embeddings",
      requestBodyValues: {},
      statusCode: 401,
    })
    mocks.resolveEmbeddingModel.mockResolvedValue({
      model: {},
      modelId: "text-embedding-ada-002",
      provider: "openai",
    })
    mocks.embed.mockRejectedValue(keyError)
    mocks.isInvalidApiKeyError.mockReturnValue(true)

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.logProviderError).toHaveBeenCalledWith({
      provider: "openai",
      workspaceId: "workspace-1",
      error: keyError,
    })
    expect(mocks.markEmbeddingFailed).toHaveBeenCalledOnce()
  })

  test("logs any other provider error without an Error Log and without throwing", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      model: {},
      modelId: "text-embedding-ada-002",
      provider: "openai",
    })
    mocks.embed.mockRejectedValue(new Error("rate limited"))

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.logProviderError).not.toHaveBeenCalled()
    expect(mocks.loggerError).toHaveBeenCalled()
    expect(mocks.markEmbeddingFailed).toHaveBeenCalledOnce()
  })
})
