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
  saveChunkEmbedding: vi.fn(),
  findBy: vi.fn(),
  getEmbeddingAvailability: vi.fn(),
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  claimKey: vi.fn(),
  releaseKeyIfOwner: vi.fn(),
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    claimKey: mocks.claimKey,
    releaseKeyIfOwner: mocks.releaseKeyIfOwner,
  },
}))

vi.mock("@chatbotx.io/ai", () => ({
  isInvalidApiKeyError: mocks.isInvalidApiKeyError,
}))

vi.mock("@chatbotx.io/business", () => ({
  aiFileService: {
    markEmbeddingFailed: mocks.markEmbeddingFailed,
    saveChunkEmbedding: mocks.saveChunkEmbedding,
    findBy: mocks.findBy,
  },
}))

vi.mock("@chatbotx.io/business/ai-platform", () => ({
  aiPlatformWorkspaceService: {
    getEmbeddingAvailability: mocks.getEmbeddingAvailability,
  },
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
  logger: {
    error: mocks.loggerError,
    warn: mocks.loggerWarn,
    info: mocks.loggerInfo,
  },
}))

const ownOpenAI = {
  model: {},
  modelId: "text-embedding-ada-002",
  provider: "openai",
  modelKey: "openai:text-embedding-ada-002",
  source: "own",
}

describe("processPendingEmbedding", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findOrFail.mockResolvedValue({
      aiFileId: "file-1",
      content: "knowledge chunk",
      id: "embedding-1",
      status: "pending",
      workspaceId: "workspace-1",
    })
    mocks.isInvalidApiKeyError.mockReturnValue(false)
    mocks.saveChunkEmbedding.mockResolvedValue(true)
    mocks.claimKey.mockResolvedValue(true)
    mocks.releaseKeyIfOwner.mockResolvedValue(true)
  })

  test("a second job of a chunk another job is embedding neither reads nor embeds it", async () => {
    mocks.claimKey.mockResolvedValue(false)

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.claimKey).toHaveBeenCalledWith(
      "ai-file-embedding:claim:embedding-1",
      expect.any(String),
      120,
    )
    expect(mocks.findOrFail).not.toHaveBeenCalled()
    expect(mocks.embed).not.toHaveBeenCalled()
    expect(mocks.releaseKeyIfOwner).not.toHaveBeenCalled()
  })

  test("the claim is taken before the status read and released after the save", async () => {
    const order: string[] = []
    mocks.claimKey.mockImplementation(() => {
      order.push("claim")
      return Promise.resolve(true)
    })
    mocks.findOrFail.mockImplementation(() => {
      order.push("read")
      return Promise.resolve({
        aiFileId: "file-1",
        content: "knowledge chunk",
        id: "embedding-1",
        status: "pending",
        workspaceId: "workspace-1",
      })
    })
    mocks.saveChunkEmbedding.mockImplementation(() => {
      order.push("save")
      return Promise.resolve(true)
    })
    mocks.releaseKeyIfOwner.mockImplementation(() => {
      order.push("release")
      return Promise.resolve(true)
    })
    mocks.resolveEmbeddingModel.mockResolvedValue(ownOpenAI)
    mocks.embed.mockResolvedValue({ embedding: [0.1] })

    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })

    expect(order).toEqual(["claim", "read", "save", "release"])
    const owner = mocks.claimKey.mock.calls[0]?.[1]
    expect(mocks.releaseKeyIfOwner).toHaveBeenCalledWith(
      "ai-file-embedding:claim:embedding-1",
      owner,
    )
  })

  test("the claim is released even when reading the chunk throws, and a failed release is only logged", async () => {
    mocks.findOrFail.mockRejectedValue(new Error("AI embedding not found"))
    mocks.releaseKeyIfOwner.mockRejectedValue(new Error("redis down"))

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).rejects.toThrow("AI embedding not found")

    expect(mocks.releaseKeyIfOwner).toHaveBeenCalled()
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ embeddingId: "embedding-1" }),
      "processPendingEmbedding: could not release the chunk claim",
    )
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
    mocks.resolveEmbeddingModel.mockResolvedValue(ownOpenAI)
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

  test("stores the vector pinned to the model it was embedded with", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue(ownOpenAI)
    mocks.embed.mockResolvedValue({ embedding: [0.1, 0.2] })

    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })

    expect(mocks.saveChunkEmbedding).toHaveBeenCalledWith({
      embeddingId: "embedding-1",
      workspaceId: "workspace-1",
      embedding: [0.1, 0.2],
      modelKey: "openai:text-embedding-ada-002",
    })
    expect(mocks.markEmbeddingFailed).not.toHaveBeenCalled()
  })

  test("the workspace switched model under the job: the chunk is marked failed", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue(ownOpenAI)
    mocks.embed.mockResolvedValue({ embedding: [0.1] })
    mocks.saveChunkEmbedding.mockResolvedValue(false)
    // The file still holds the old model; the workspace now uses OpenAI.
    mocks.findBy.mockResolvedValue({
      id: "file-1",
      embeddingModelKey: "gemini:gemini-embedding-001",
    })
    mocks.getEmbeddingAvailability.mockResolvedValue({
      kind: "own",
      modelKey: "openai:text-embedding-ada-002",
    })

    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })

    expect(mocks.markEmbeddingFailed).toHaveBeenCalledWith({
      embeddingId: "embedding-1",
      workspaceId: "workspace-1",
    })
  })

  test("a newer run already moved the file to the current model: the chunk is left to it", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue(ownOpenAI)
    mocks.embed.mockResolvedValue({ embedding: [0.1] })
    mocks.saveChunkEmbedding.mockResolvedValue(false)
    mocks.findBy.mockResolvedValue({
      id: "file-1",
      embeddingModelKey: "gemini:gemini-embedding-001",
    })
    mocks.getEmbeddingAvailability.mockResolvedValue({
      kind: "aiPlatform",
      modelKey: "gemini:gemini-embedding-001",
    })

    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })

    expect(mocks.markEmbeddingFailed).not.toHaveBeenCalled()
  })

  test("a rejected AI Platform key never blames the workspace's integration", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      ...ownOpenAI,
      source: "aiPlatform",
    })
    mocks.embed.mockRejectedValue(new Error("bad key"))
    mocks.isInvalidApiKeyError.mockReturnValue(true)

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.logProviderError).not.toHaveBeenCalled()
    expect(mocks.loggerError).toHaveBeenCalled()
    expect(mocks.markEmbeddingFailed).toHaveBeenCalledOnce()
  })

  test("logs any other provider error without an Error Log and without throwing", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue(ownOpenAI)
    mocks.embed.mockRejectedValue(new Error("rate limited"))

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.logProviderError).not.toHaveBeenCalled()
    expect(mocks.loggerError).toHaveBeenCalled()
    expect(mocks.markEmbeddingFailed).toHaveBeenCalledOnce()
  })
})
