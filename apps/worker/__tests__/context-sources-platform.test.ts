import { AiPlatformAdmissionError } from "@chatbotx.io/business/ai-platform-credential"
import { beforeEach, describe, expect, test, vi } from "vitest"

class FakeNotConfigured extends Error {
  readonly reason?: string

  constructor(message: string, reason?: string) {
    super(message)
    this.reason = reason
  }
}

const mocks = vi.hoisted(() => ({
  prepareContext: vi.fn(),
  resolveEmbeddingModel: vi.fn(),
  embed: vi.fn(),
  findOrFail: vi.fn(),
  update: vi.fn(),
  set: vi.fn(),
}))

vi.mock(
  "../src/integration/handlers/automated-response/system-tools/context-sources/registry",
  () => ({
    getContextSourceAdapter: () => ({ prepareContext: mocks.prepareContext }),
  }),
)
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))
vi.mock("../src/ai-agent/lib/embedding-model", () => ({
  EmbeddingProviderNotConfiguredError: FakeNotConfigured,
  resolveEmbeddingModel: mocks.resolveEmbeddingModel,
}))
vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    update: () => ({
      set: (values: Record<string, unknown>) => {
        mocks.set(values)
        return { where: async () => undefined }
      },
    }),
  },
  eq: vi.fn(),
  findOrFail: mocks.findOrFail,
}))
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  embed: mocks.embed,
}))

const { createDocumentReaderExecutor } = await import(
  "../src/integration/handlers/automated-response/system-tools/document-reader"
)
const { createUrlReaderExecutor } = await import(
  "../src/integration/handlers/automated-response/system-tools/url-reader"
)
const { processConversationSourceEmbedding } = await import(
  "../src/ai-agent/handlers/process-conversation-source-embedding"
)

const context = {
  workspaceId: "ws-1",
  conversationId: "conv-1",
} as never

const failures = [
  [
    "platform provider disabled",
    () => new FakeNotConfigured("off", "disabled"),
  ],
  ["admission rejected", () => new AiPlatformAdmissionError("notConfigured")],
] as const

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findOrFail.mockResolvedValue({
    id: "ce-1",
    workspaceId: "ws-1",
    sourceId: "src-1",
    content: "text",
    status: "pending",
  })
})

describe.each(failures)("context sources when %s", (_label, makeError) => {
  test("document-reader answers with a message instead of throwing", async () => {
    mocks.prepareContext.mockRejectedValue(makeError())
    const run = createDocumentReaderExecutor({ fileOnlyTrigger: false })
    await expect(
      run({ query: "q", documentContext: undefined } as never, context),
    ).resolves.toEqual(expect.any(String))
  })

  test("url-reader answers with a message instead of throwing", async () => {
    mocks.prepareContext.mockRejectedValue(makeError())
    const run = createUrlReaderExecutor({ fileOnlyTrigger: false })
    await expect(
      run({ query: "q", url: "https://example.test" } as never, context),
    ).resolves.toEqual(expect.any(String))
  })

  test("conversation source embedding goes to error, writes no vector, does not throw", async () => {
    mocks.resolveEmbeddingModel.mockResolvedValue({ model: "m" })
    mocks.embed.mockRejectedValue(makeError())
    mocks.resolveEmbeddingModel.mockRejectedValueOnce(makeError())
    await expect(
      processConversationSourceEmbedding({ conversationEmbeddingId: "ce-1" }),
    ).resolves.toBeUndefined()
    const writes = mocks.set.mock.calls.map(([values]) => values)
    expect(writes.at(-1)).toMatchObject({ status: "error" })
    expect(writes.some((values) => "embedding" in values)).toBe(false)
  })
})
