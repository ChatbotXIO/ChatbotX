import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { APICallError } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { processConversationSourceEmbedding } from "../src/ai-agent/handlers/process-conversation-source-embedding"
import { processPendingEmbedding } from "../src/ai-agent/handlers/process-pending-embeddings"
import { EmbeddingProviderNotConfiguredError } from "../src/ai-agent/lib/embedding-model"

const mocks = vi.hoisted(() => ({
  embed: vi.fn(),
  findPending: vi.fn(),
  finish: vi.fn(),
  findOrFail: vi.fn(),
  loggerError: vi.fn(),
  logProviderError: vi.fn(),
  markEmbeddingFailed: vi.fn(),
  recordOutcome: vi.fn(),
  resolveEmbeddingModel: vi.fn(),
  update: vi.fn(),
  saveChunkEmbedding: vi.fn(),
  findBy: vi.fn(),
  getEmbeddingAvailability: vi.fn(),
  loggerWarn: vi.fn(),
  loggerInfo: vi.fn(),
  enqueue: vi.fn(),
  claimKey: vi.fn(),
  releaseKeyIfOwner: vi.fn(),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  aiAgentQueue: { add: mocks.enqueue },
  AIJobAction: {
    processConversationSourceEmbedding: "conversation",
    processPendingEmbedding: "processPendingEmbedding",
  },
}))

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: {
    claimKey: mocks.claimKey,
    releaseKeyIfOwner: mocks.releaseKeyIfOwner,
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationEmbeddingService: {
    findPending: mocks.findPending,
    finish: mocks.finish,
  },
  aiFileService: {
    markEmbeddingFailed: mocks.markEmbeddingFailed,
    saveChunkEmbedding: mocks.saveChunkEmbedding,
    findBy: mocks.findBy,
    findEmbedding: mocks.findOrFail,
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

vi.mock("@chatbotx.io/business/ai-platform/runtime", () => ({
  recordPlatformBusinessOutcome: mocks.recordOutcome,
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  aiEmbeddingModel: {},
}))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  embed: mocks.embed,
}))

vi.mock("../src/ai-agent/lib/embedding-model", () => ({
  EmbeddingProviderNotConfiguredError: class extends Error {},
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

function apiFailure(statusCode: number, code?: string) {
  return new APICallError({
    message: "sensitive provider message",
    url: "",
    requestBodyValues: { input: "private chunk" },
    statusCode,
    responseBody: JSON.stringify({ error: { code } }),
  })
}

const conversationJob = { conversationEmbeddingId: "conversation-chunk" }
const pendingChunk = {
  id: conversationJob.conversationEmbeddingId,
  workspaceId: "ws-1",
  modelKey: ownOpenAI.modelKey,
  content: "chunk",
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
    mocks.saveChunkEmbedding.mockResolvedValue(true)
    mocks.findBy.mockResolvedValue({ embeddingModelKey: ownOpenAI.modelKey })
    mocks.claimKey.mockResolvedValue(true)
    mocks.releaseKeyIfOwner.mockResolvedValue(true)
  })

  test.each([
    [true, "stored"],
    [false, "notStored"],
  ] as const)("records both managed embedding writes returning %s", async (saved, outcome) => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      ...ownOpenAI,
      source: "aiPlatform",
    })
    mocks.embed.mockResolvedValue({ embedding: [0.1] })
    mocks.findPending.mockResolvedValueOnce({
      id: "conversation-chunk",
      workspaceId: "ws-1",
      modelKey: ownOpenAI.modelKey,
      content: "chunk",
    })
    mocks.saveChunkEmbedding.mockResolvedValueOnce(saved)
    mocks.finish.mockResolvedValueOnce(saved)

    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })
    await processConversationSourceEmbedding({
      conversationEmbeddingId: "conversation-chunk",
    })

    expect(mocks.recordOutcome.mock.calls).toEqual([[outcome], [outcome]])
    expect(mocks.markEmbeddingFailed).not.toHaveBeenCalled()
    expect(mocks.finish).toHaveBeenCalledTimes(1)
  })

  test("records a failed vector write without repeating the paid call", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      ...ownOpenAI,
      source: "aiPlatform",
    })
    mocks.embed.mockResolvedValue({ embedding: [0.1] })
    mocks.saveChunkEmbedding.mockRejectedValueOnce(new Error("write failed"))
    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })
    expect(mocks.recordOutcome).toHaveBeenCalledExactlyOnceWith("notStored")
    expect(mocks.embed).toHaveBeenCalledTimes(1)
    expect(mocks.markEmbeddingFailed).toHaveBeenCalledTimes(1)
  })

  test("replayed calls leave pending work for recovery without a busy deferral", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      ...ownOpenAI,
      source: "aiPlatform",
    })
    mocks.embed.mockRejectedValue(new AiPlatformError("callReplayed"))
    mocks.findPending.mockResolvedValueOnce({
      id: "conversation-chunk",
      workspaceId: "ws-1",
      modelKey: ownOpenAI.modelKey,
      content: "chunk",
    })
    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })
    await processConversationSourceEmbedding({
      conversationEmbeddingId: "conversation-chunk",
    })
    expect(mocks.releaseKeyIfOwner).toHaveBeenCalledTimes(2)
    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.recordOutcome).not.toHaveBeenCalled()
    expect(mocks.markEmbeddingFailed).not.toHaveBeenCalled()
    expect(mocks.finish).not.toHaveBeenCalled()
  })

  test.each([
    429, 503,
  ])("HTTP %i leaves both chunks pending for a fresh attempt", async (status) => {
    mocks.resolveEmbeddingModel.mockResolvedValue(ownOpenAI)
    mocks.findPending.mockResolvedValue(pendingChunk)
    mocks.embed.mockRejectedValue(apiFailure(status))
    const fileJob = { aiEmbeddingId: "embedding-1" }
    await expect(processPendingEmbedding(fileJob)).rejects.toThrow(
      `Embedding request failed (HTTP ${status})`,
    )
    await expect(
      processConversationSourceEmbedding(conversationJob),
    ).rejects.toThrow(`Embedding request failed (HTTP ${status})`)
    expect(mocks.finish).not.toHaveBeenCalled()
    expect(mocks.markEmbeddingFailed).not.toHaveBeenCalled()
    expect(mocks.releaseKeyIfOwner).toHaveBeenCalledTimes(2)
    expect(mocks.embed).toHaveBeenCalledWith(
      expect.objectContaining({ maxRetries: 0 }),
    )

    mocks.embed.mockResolvedValue({ embedding: [1] })
    await processPendingEmbedding(fileJob)
    await processConversationSourceEmbedding(conversationJob, true)
    expect(mocks.saveChunkEmbedding).toHaveBeenCalledOnce()
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      embedding: [1],
    })
  })

  test("exhausted conversation attempts mark the chunk failed", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue({
      ...ownOpenAI,
      source: "aiPlatform",
    })
    mocks.findPending.mockResolvedValueOnce(pendingChunk)
    mocks.embed.mockRejectedValueOnce(apiFailure(503))
    await expect(
      processConversationSourceEmbedding(conversationJob, true),
    ).rejects.toThrow("HTTP 503")
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      errorMessage: "Failed to embed conversation chunk",
    })
  })

  test.each([
    "credit_balance_exhausted",
    "insufficient_quota",
  ])("does not retry %s", async (code) => {
    mocks.resolveEmbeddingModel.mockResolvedValue(ownOpenAI)
    mocks.findPending.mockResolvedValueOnce(pendingChunk)
    mocks.embed.mockRejectedValue(apiFailure(429, code))
    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })
    await processConversationSourceEmbedding(conversationJob)
    expect(mocks.markEmbeddingFailed).toHaveBeenCalledOnce()
    expect(mocks.finish).toHaveBeenCalledOnce()
    expect(mocks.loggerError).not.toHaveBeenCalled()
    expect(JSON.stringify(mocks.logProviderError.mock.calls)).not.toContain(
      "private chunk",
    )
  })

  test("a busy owner releases the claim and leaves both chunk types eligible for deferral", async () => {
    const error = new AiPlatformError("platformBusy")
    mocks.resolveEmbeddingModel.mockResolvedValue({
      ...ownOpenAI,
      source: "aiPlatform",
    })
    mocks.embed.mockRejectedValueOnce(error).mockRejectedValueOnce(error)
    mocks.findPending.mockResolvedValueOnce({
      id: "conversation-chunk",
      workspaceId: "ws-1",
      modelKey: ownOpenAI.modelKey,
      content: "chunk",
    })
    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).rejects.toBe(error)
    await expect(
      processConversationSourceEmbedding({
        conversationEmbeddingId: "conversation-chunk",
      }),
    ).rejects.toBe(error)
    expect(mocks.releaseKeyIfOwner).toHaveBeenCalledTimes(2)
    expect(mocks.markEmbeddingFailed).not.toHaveBeenCalled()
    expect(mocks.finish).not.toHaveBeenCalled()
    expect(mocks.saveChunkEmbedding).not.toHaveBeenCalled()
  })

  test("a second job of a chunk another job is embedding neither reads nor embeds it", async () => {
    mocks.claimKey.mockResolvedValue(false)

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.enqueue).toHaveBeenCalledWith(
      "processPendingEmbedding",
      expect.objectContaining({
        data: { aiEmbeddingId: "embedding-1", claimRetry: 1 },
      }),
      expect.objectContaining({ delay: 125_000 }),
    )
    expect(mocks.claimKey).toHaveBeenCalledWith(
      "ai-file-embedding:claim:embedding-1",
      expect.any(String),
      120,
    )
    expect(mocks.findOrFail).not.toHaveBeenCalled()
    expect(mocks.embed).not.toHaveBeenCalled()
    expect(mocks.releaseKeyIfOwner).not.toHaveBeenCalled()
  })

  test("skips stale deliveries, including legacy jobs, before calling the provider", async () => {
    mocks.findBy.mockResolvedValue({
      embeddingModelKey: ownOpenAI.modelKey,
      processingRun: { id: "new" },
    })
    await processPendingEmbedding({
      aiEmbeddingId: "embedding-1",
      runId: "old",
    })
    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })
    expect(mocks.embed).not.toHaveBeenCalled()
    expect(mocks.markEmbeddingFailed).not.toHaveBeenCalled()
  })
  test("unknown legacy model requires explicit reindex", async () => {
    mocks.findBy.mockResolvedValue({ embeddingModelKey: null })
    await processPendingEmbedding({ aiEmbeddingId: "embedding-1" })
    expect(mocks.embed).not.toHaveBeenCalled()
    expect(mocks.markEmbeddingFailed).toHaveBeenCalledOnce()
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
      "Could not release embedding claim",
    )
  })

  test("logs and marks the chunk failed without throwing when its provider is unavailable", async () => {
    const providerError = new EmbeddingProviderNotConfiguredError(
      "missing integration",
    )
    mocks.resolveEmbeddingModel.mockRejectedValue(providerError)

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.loggerError).not.toHaveBeenCalled()
    expect(mocks.markEmbeddingFailed).toHaveBeenCalledWith({
      modelKey: ownOpenAI.modelKey,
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

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.logProviderError).toHaveBeenCalledWith({
      provider: "openai",
      workspaceId: "workspace-1",
      error: "AI provider rejected the API key",
      httpCode: "401",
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
    expect(mocks.recordOutcome).not.toHaveBeenCalled()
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
      modelKey: "gemini:gemini-embedding-001",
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
    mocks.findBy.mockResolvedValue({
      processingRun: { id: "new" },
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
    mocks.embed.mockRejectedValue(apiFailure(401))

    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).resolves.toBeUndefined()

    expect(mocks.logProviderError).not.toHaveBeenCalled()
    expect(mocks.loggerError).not.toHaveBeenCalled()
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

describe("conversation chunk delivery", () => {
  test("a managed write error records notStored and avoids provider retry", async () => {
    mocks.claimKey.mockResolvedValue(true)
    mocks.findPending.mockResolvedValueOnce({
      id: "conversation-chunk",
      workspaceId: "ws-1",
      modelKey: ownOpenAI.modelKey,
      content: "chunk",
    })
    mocks.resolveEmbeddingModel.mockResolvedValue({
      ...ownOpenAI,
      source: "aiPlatform",
    })
    mocks.embed.mockResolvedValueOnce({ embedding: [0.1] })
    mocks.finish.mockRejectedValueOnce(new Error("write failed"))
    await processConversationSourceEmbedding({
      conversationEmbeddingId: "conversation-chunk",
    })
    expect(mocks.recordOutcome).toHaveBeenCalledExactlyOnceWith("notStored")
    expect(mocks.embed).toHaveBeenCalledTimes(1)
    expect(mocks.loggerError).toHaveBeenCalledOnce()
  })

  test("a busy duplicate is delayed and a completed chunk never calls the provider again", async () => {
    const job = { conversationEmbeddingId: "conv-chunk" }
    const invoked = Promise.withResolvers<void>()
    const response = Promise.withResolvers<{ embedding: number[] }>()
    mocks.claimKey
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    mocks.findPending
      .mockResolvedValueOnce({
        id: "conv-chunk",
        workspaceId: "workspace-1",
        conversationId: "conv-1",
        sourceId: "source-1",
        content: "sample",
        modelKey: ownOpenAI.modelKey,
      })
      .mockResolvedValue(undefined)
    mocks.resolveEmbeddingModel.mockResolvedValue(ownOpenAI)
    mocks.embed.mockImplementationOnce(() => {
      invoked.resolve()
      return response.promise
    })
    const first = processConversationSourceEmbedding(job)
    await invoked.promise
    await processConversationSourceEmbedding(job)
    expect(mocks.enqueue).toHaveBeenCalledWith(
      "conversation",
      expect.objectContaining({ data: { ...job, claimRetry: 1 } }),
      expect.objectContaining({ delay: 125_000 }),
    )
    response.resolve({ embedding: [0.1] })
    await first
    await processConversationSourceEmbedding({ ...job, claimRetry: 1 })
    expect(mocks.embed).toHaveBeenCalledOnce()
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(
      {
        id: "conv-chunk",
        workspaceId: "workspace-1",
        conversationId: "conv-1",
        sourceId: "source-1",
        modelKey: ownOpenAI.modelKey,
      },
      { embedding: [0.1] },
    )
  })
  test("unknown legacy model needs reindex before any provider call", async () => {
    mocks.claimKey.mockResolvedValue(true)
    mocks.findPending.mockResolvedValueOnce({
      id: "legacy",
      modelKey: null,
      content: "sample",
    })
    await processConversationSourceEmbedding({
      conversationEmbeddingId: "legacy",
    })
    expect(mocks.resolveEmbeddingModel).not.toHaveBeenCalled()
    expect(mocks.finish).toHaveBeenCalledWith(
      { id: "legacy", modelKey: null },
      { errorMessage: "embeddingReindexRequired" },
    )
  })
  beforeEach(() => {
    vi.clearAllMocks()
  })
})
