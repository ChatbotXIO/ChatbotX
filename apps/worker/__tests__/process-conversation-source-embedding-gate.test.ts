import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * A conversation source is only chunked when something can embed the chunks.
 * Without that it must end `error` (processed again on the next read), never
 * `success` with chunks no job can embed: a `success` source is never
 * processed again, so it would stay empty for good.
 */

const mocks = vi.hoisted(() => ({
  ensureAttachmentStored: vi.fn(),
  extractTextFromFile: vi.fn(),
  findByIdWithAttachment: vi.fn(),
  update: vi.fn(),
  replaceForSource: vi.fn(),
  queueAddBulk: vi.fn(),
  getEmbeddingAvailability: vi.fn(),
  assertCanStart: vi.fn(),
}))

class MediaNotReadyErrorStub extends Error {}
class CreditsExhaustedStub extends Error {}

vi.mock("@chatbotx.io/channel-registry/media-hydration", () => ({
  ensureAttachmentStored: mocks.ensureAttachmentStored,
  MediaNotReadyError: MediaNotReadyErrorStub,
}))
vi.mock("@chatbotx.io/business", async () => ({
  assertPublicUrl: vi.fn(),
  ...(await import(
    "../../../packages/business/src/ai-file/conversation-embedding"
  )),
}))
vi.mock("../../../packages/business/src/ai-platform/workspace-service", () => ({
  aiPlatformWorkspaceService: {
    getEmbeddingAvailability: mocks.getEmbeddingAvailability,
  },
}))
vi.mock("../../../packages/business/src/ai-platform/credit-service", () => ({
  aiPlatformCreditService: { assertCanStart: mocks.assertCanStart },
}))
vi.mock("@chatbotx.io/database/partials", () => ({
  aiConversationSourceStatuses: {
    enum: {
      pending: "pending",
      success: "success",
      error: "error",
      processing: "processing",
    },
  },
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  createConversationSourceRepository: () => ({
    findByIdWithAttachment: mocks.findByIdWithAttachment,
    update: mocks.update,
  }),
  createConversationEmbeddingRepository: () => ({
    progress: vi.fn().mockResolvedValue({ total: 0 }),
    replaceForSource: mocks.replaceForSource,
  }),
}))
vi.mock("@chatbotx.io/utils", () => ({ createId: () => "id" }))
vi.mock("@chatbotx.io/worker-config", () => ({
  AI_FILES_DEFAULT_CHUNK_SIZE: 1000,
  AI_FILES_DEFAULT_OVERLAP_SIZE: 100,
  AIJobAction: { processConversationSourceEmbedding: "embed" },
  aiAgentQueue: { addBulk: mocks.queueAddBulk },
}))
vi.mock("../src/ai-agent/lib/text-extractor", () => ({
  extractTextFromFile: mocks.extractTextFromFile,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}))

const { processConversationSource } = await import(
  "../src/ai-agent/handlers/process-conversation-source"
)

const source = {
  id: "src-1",
  sourceType: "document",
  status: "pending",
  workspaceId: "ws-1",
  conversationId: "conv-1",
  attachmentId: "att-1",
  attachment: {
    id: "att-1",
    messageCreatedAt: new Date("2026-12-18T01:00:00.000Z"),
    originPath: "workspace/ws-1/doc.pdf",
    mimeType: "application/pdf",
  },
}

const aiPlatformOpenAI = {
  kind: "aiPlatform",
  provider: "openai",
  model: "text-embedding-ada-002",
  modelKey: "openai:text-embedding-ada-002",
  free: false,
  ownerId: "owner-1",
}

describe("processConversationSource — embedding gate", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findByIdWithAttachment.mockResolvedValue(source)
    mocks.ensureAttachmentStored.mockResolvedValue({
      originPath: "workspace/ws-1/doc.pdf",
      mimeType: "application/pdf",
      size: 1,
    })
    mocks.extractTextFromFile.mockResolvedValue(
      "Refunds are accepted for 30 days.",
    )
    mocks.replaceForSource.mockResolvedValue([{ id: "chunk-1" }])
    mocks.assertCanStart.mockResolvedValue(undefined)
  })

  it("no embedding provider: the source ends error and no chunk is written", async () => {
    mocks.getEmbeddingAvailability.mockResolvedValue({ kind: "none" })

    await processConversationSource({ sourceId: "src-1" } as never)

    expect(mocks.replaceForSource).not.toHaveBeenCalled()
    expect(mocks.queueAddBulk).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenLastCalledWith(
      "src-1",
      expect.objectContaining({ status: "error" }),
      expect.objectContaining({ id: "src-1" }),
    )
    expect(mocks.update).not.toHaveBeenCalledWith(
      "src-1",
      expect.objectContaining({ status: "success" }),
    )
  })

  it("AI Platform without credits: the source ends error and no chunk is written", async () => {
    mocks.getEmbeddingAvailability.mockResolvedValue(aiPlatformOpenAI)
    mocks.assertCanStart.mockRejectedValue(
      new CreditsExhaustedStub("creditsExhausted"),
    )

    await processConversationSource({ sourceId: "src-1" } as never)

    expect(mocks.assertCanStart).toHaveBeenCalledWith(aiPlatformOpenAI)
    expect(mocks.replaceForSource).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenLastCalledWith(
      "src-1",
      expect.objectContaining({ status: "error" }),
      expect.objectContaining({ id: "src-1" }),
    )
  })

  it("AI Platform with credits: chunks are pinned to its model and queued", async () => {
    mocks.getEmbeddingAvailability.mockResolvedValue(aiPlatformOpenAI)

    await processConversationSource({ sourceId: "src-1" } as never)

    expect(mocks.replaceForSource).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "src-1",
        workspaceId: "ws-1",
        modelKey: "openai:text-embedding-ada-002",
      }),
    )
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.queueAddBulk).toHaveBeenCalledTimes(1)
  })

  it("the workspace's own key is never checked for AI credits", async () => {
    mocks.getEmbeddingAvailability.mockResolvedValue({
      kind: "own",
      provider: "gemini",
      model: "gemini-embedding-001",
      modelKey: "gemini:gemini-embedding-001",
    })

    await processConversationSource({ sourceId: "src-1" } as never)

    expect(mocks.assertCanStart).not.toHaveBeenCalled()
    expect(mocks.replaceForSource).toHaveBeenCalledWith(
      expect.objectContaining({ modelKey: "gemini:gemini-embedding-001" }),
    )
  })
})
