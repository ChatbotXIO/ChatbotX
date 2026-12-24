import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  embed: vi.fn(),
  findManyBySource: vi.fn(),
  resolveEmbeddingModel: vi.fn(),
  vectorSearch: vi.fn(),
  availability: vi.fn(),
  findByKey: vi.fn(),
  findLatestByConversation: vi.fn(),
  updateSource: vi.fn(),
  queueAdd: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  createConversationEmbeddingRepository: () => ({
    progress: vi.fn().mockResolvedValue({ total: 10, missing: 0 }),
    findManyBySource: mocks.findManyBySource,
    vectorSearch: mocks.vectorSearch,
  }),
  createConversationSourceRepository: () => ({
    findByKey: mocks.findByKey,
    findLatestByConversation: mocks.findLatestByConversation,
    update: mocks.updateSource,
  }),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  AIJobAction: { processConversationSource: "processConversationSource" },
  aiAgentQueue: { add: mocks.queueAdd },
}))

vi.mock("ai", () => ({ embed: mocks.embed }))

vi.mock("../src/ai-agent/lib/embedding-model", () => ({
  resolveEmbeddingModel: mocks.resolveEmbeddingModel,
}))

vi.mock(
  "@chatbotx.io/business",
  async () =>
    await import(
      "../../../packages/business/src/ai-file/conversation-embedding"
    ),
)
vi.mock("../../../packages/business/src/ai-platform/workspace-service", () => ({
  aiPlatformWorkspaceService: { getEmbeddingAvailability: mocks.availability },
}))
vi.mock("../../../packages/business/src/ai-platform/credit-service", () => ({
  aiPlatformCreditService: { assertCanStart: vi.fn() },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

const { documentContextSourceAdapter } = await import(
  "../src/integration/handlers/automated-response/system-tools/context-sources/document-source"
)
const { urlContextSourceAdapter } = await import(
  "../src/integration/handlers/automated-response/system-tools/context-sources/url-source"
)

const resolvedSource = {
  source: {
    id: "source-1",
    status: "success",
    summary: null,
    workspaceId: "workspace-1",
  },
} as never

describe.each([
  ["document", documentContextSourceAdapter],
  ["url", urlContextSourceAdapter],
])("%s context source workspace scoping", (_label, adapter) => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findManyBySource.mockResolvedValue([])
    mocks.vectorSearch.mockResolvedValue([])
    mocks.resolveEmbeddingModel.mockResolvedValue({
      model: {},
      modelKey: "openai:text-embedding-ada-002",
    })
    mocks.embed.mockResolvedValue({ embedding: [0.1, 0.2] })
  })

  test("vector search is scoped to the source's workspace", async () => {
    await adapter.retrieveRelevantChunks({ query: "price", resolvedSource })

    expect(mocks.vectorSearch).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "source-1",
        workspaceId: "workspace-1",
        // Only a source of the query's model (or NULL) is compared.
        modelKey: "openai:text-embedding-ada-002",
      }),
    )
  })

  test("listing cached chunks is scoped to the source's workspace", async () => {
    await adapter.retrieveRelevantChunks({ query: "  ", resolvedSource })

    expect(mocks.findManyBySource).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: "source-1",
        workspaceId: "workspace-1",
      }),
    )
  })
})

describe("url context source after an embedding model change", () => {
  const source = (status: string) => ({
    id: "source-1",
    status,
    workspaceId: "workspace-1",
    conversationId: "conversation-1",
    embeddingModelKey: "gemini:gemini-embedding-001",
    updatedAt: new Date(),
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findByKey.mockResolvedValue(source("success"))
    mocks.queueAdd.mockResolvedValue(undefined)
  })

  test("a processed source of another model is processed again", async () => {
    mocks.availability.mockResolvedValue({ kind: "own", modelKey: "another" })
    mocks.updateSource.mockResolvedValue(source("pending"))
    mocks.findLatestByConversation.mockResolvedValueOnce(source("success"))

    await urlContextSourceAdapter.resolveSource({
      workspaceId: "workspace-1",
      conversationId: "conversation-1",
      messageId: "message-1",
      sourceHint: "https://example.com",
    } as never)

    expect(mocks.updateSource).toHaveBeenCalledWith(
      "source-1",
      {
        status: "pending",
        errorMessage: null,
      },
      expect.objectContaining({ id: "source-1" }),
    )
    expect(mocks.queueAdd).toHaveBeenCalledTimes(1)
  })

  test("a processed source of the current model is kept", async () => {
    mocks.availability.mockResolvedValue({
      kind: "own",
      modelKey: "gemini:gemini-embedding-001",
    })
    mocks.findLatestByConversation.mockResolvedValue(source("success"))

    await urlContextSourceAdapter.resolveSource({
      workspaceId: "workspace-1",
      conversationId: "conversation-1",
      messageId: "message-1",
      sourceHint: "https://example.com",
    } as never)

    expect(mocks.updateSource).not.toHaveBeenCalled()
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })
})
