import { AiPlatformAdmissionError } from "@chatbotx.io/business/ai-platform-credential"
import { RetryError } from "ai"
import { UnrecoverableError } from "bullmq"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  embed: vi.fn(),
  findOrFail: vi.fn(),
  logProviderError: vi.fn(),
  resolveEmbeddingModel: vi.fn(),
  update: vi.fn(),
  warn: vi.fn(),
}))

class FakeNotConfigured extends Error {
  readonly reason?: string

  constructor(message: string, reason?: string) {
    super(message)
    this.reason = reason
  }
}

vi.mock("@chatbotx.io/ai", () => ({ isInvalidApiKeyError: () => false }))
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
vi.mock("@chatbotx.io/database/schema", () => ({ aiEmbeddingModel: {} }))
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  embed: mocks.embed,
}))
vi.mock("../src/ai-agent/lib/embedding-model", () => ({
  EmbeddingProviderNotConfiguredError: FakeNotConfigured,
  resolveEmbeddingModel: mocks.resolveEmbeddingModel,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: mocks.warn },
}))

const { processPendingEmbedding } = await import(
  "../src/ai-agent/handlers/process-pending-embeddings"
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findOrFail.mockResolvedValue({
    content: "chunk",
    id: "embedding-1",
    status: "pending",
    workspaceId: "ws-1",
  })
  mocks.resolveEmbeddingModel.mockResolvedValue({
    model: "openai-embedding",
    modelId: "text-embedding-ada-002",
    provider: "openai",
  })
})

describe("processPendingEmbedding on a platform key", () => {
  test("admission rejected: no retry, Error Log with the reason, no vector written", async () => {
    mocks.embed.mockRejectedValue(
      new RetryError({
        message: "failed",
        reason: "errorNotRetryable",
        errors: [new AiPlatformAdmissionError("notConfigured")],
      }),
    )
    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).rejects.toBeInstanceOf(UnrecoverableError)
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.logProviderError).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "openai",
        workspaceId: "ws-1",
        error: expect.objectContaining({ reason: "notConfigured" }),
      }),
    )
  })

  test("platform provider disabled at resolve: no retry, no provider switch", async () => {
    mocks.resolveEmbeddingModel.mockRejectedValue(
      new FakeNotConfigured("unavailable", "disabled"),
    )
    await expect(
      processPendingEmbedding({ aiEmbeddingId: "embedding-1" }),
    ).rejects.toBeInstanceOf(UnrecoverableError)
    expect(mocks.embed).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: "disabled",
        credentialSource: "platform",
      }),
      expect.any(String),
    )
  })
})
