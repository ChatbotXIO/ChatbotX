import type { AiConversationSourceModel } from "@chatbotx.io/database/repositories"
import { beforeEach, expect, test, vi } from "vitest"
import { AiPlatformError } from "../src/ai-platform/types"

const mocks = vi.hoisted(() => ({
  progress: vi.fn(),
  claimMissing: vi.fn(),
  replaceForSource: vi.fn(),
  update: vi.fn(),
  getEmbeddingAvailability: vi.fn(),
  assertCanStart: vi.fn(),
  addBulk: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  createConversationEmbeddingRepository: () => mocks,
  createConversationSourceRepository: () => mocks,
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  aiAgentQueue: { addBulk: mocks.addBulk },
  AIJobAction: { processConversationSourceEmbedding: "embed" },
}))
vi.mock("../src/ai-platform/credit-service", () => ({
  aiPlatformCreditService: mocks,
}))
vi.mock("../src/ai-platform/workspace-service", () => ({
  aiPlatformWorkspaceService: mocks,
}))

const { conversationEmbeddingService } = await import(
  "../src/ai-file/conversation-embedding"
)

const source: AiConversationSourceModel = {
  id: "src",
  workspaceId: "ws",
  conversationId: "conv",
  sourceType: "url",
  sourceKey: "url",
  messageId: "msg",
  attachmentId: null,
  contentHash: null,
  mimeType: null,
  title: null,
  metadata: null,
  summary: null,
  errorMessage: null,
  status: "success",
  embeddingModelKey: "openai:text-embedding-ada-002",
  createdAt: new Date(),
  updatedAt: new Date(),
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.progress.mockResolvedValue({ total: 100, missing: 40, stale: 40 })
  mocks.update.mockImplementation((_id, patch, original) => ({
    ...original,
    ...patch,
  }))
  mocks.getEmbeddingAvailability.mockResolvedValue({
    kind: "aiPlatform",
    free: false,
    ownerId: "owner",
    modelKey: source.embeddingModelKey,
  })
})

test.each([
  "own",
  "aiPlatform",
])("two parallel reads enqueue only the 40 missing chunks on %s", async (kind) => {
  mocks.getEmbeddingAvailability.mockResolvedValue({
    kind,
    modelKey: source.embeddingModelKey,
  })
  const missing = Array.from({ length: 40 }, (_, index) => ({
    id: String(index + 60),
  }))
  mocks.claimMissing.mockResolvedValueOnce(missing).mockResolvedValueOnce([])
  const read = () => conversationEmbeddingService.prepare(source)
  await Promise.all([read(), read()])
  expect(mocks.claimMissing).toHaveBeenCalledWith({
    sourceId: source.id,
    workspaceId: source.workspaceId,
    conversationId: source.conversationId,
    modelKey: source.embeddingModelKey,
  })
  expect(mocks.assertCanStart).toHaveBeenCalledTimes(kind === "own" ? 0 : 2)
  expect(mocks.addBulk).toHaveBeenCalledOnce()
  expect(mocks.addBulk.mock.calls[0]?.[0]).toEqual(
    missing.map(({ id }) =>
      expect.objectContaining({
        data: { type: "embed", data: { conversationEmbeddingId: id } },
      }),
    ),
  )
  expect(mocks.replaceForSource).not.toHaveBeenCalled()
})

test("unknown original model blocks paid recovery and preserves the successful chunks", async () => {
  const original = { ...source, embeddingModelKey: null }
  const prepared = await conversationEmbeddingService.prepare(original)
  expect(prepared).toMatchObject({
    status: "error",
    errorMessage: "embeddingReindexRequired",
  })
  await conversationEmbeddingService.prepare(prepared)
  expect(mocks.update).toHaveBeenCalledOnce()
  expect(mocks.getEmbeddingAvailability).not.toHaveBeenCalled()
  expect(mocks.claimMissing).not.toHaveBeenCalled()
  expect(mocks.addBulk).not.toHaveBeenCalled()
})

test("exhausted credits preserve retry eligibility without claiming a chunk", async () => {
  mocks.assertCanStart.mockRejectedValueOnce(
    new AiPlatformError("creditsExhausted"),
  )
  await conversationEmbeddingService.prepare(source)
  expect(mocks.claimMissing).not.toHaveBeenCalled()
  expect(mocks.addBulk).not.toHaveBeenCalled()
  expect(mocks.update).not.toHaveBeenCalled()
})

test("a complete legacy source stays readable without resolving a paid model", async () => {
  mocks.progress.mockResolvedValue({ total: 100, missing: 0, stale: 0 })
  const legacy = { ...source, embeddingModelKey: null }
  expect(await conversationEmbeddingService.prepare(legacy)).toBe(legacy)
  expect(mocks.getEmbeddingAvailability).not.toHaveBeenCalled()
})
