import { processStreamingText } from "@chatbotx.io/ai"
import { getAIToolset } from "@chatbotx.io/ai/server"
import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { recordPlatformBusinessOutcome } from "@chatbotx.io/business/ai-platform/runtime"
import type {
  AIAgentModel,
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { type ModelMessage, streamText } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { replyByAI } from "../src/integration/handlers/automated-response/replies"
import type { RichActionExecutionResult } from "../src/integration/handlers/rich-response/action-executor"
import { handoffExecutorService } from "../src/trigger/services/handoff-executor.service"

// ---------------------------------------------------------------------------
// Mutable per-test state
// ---------------------------------------------------------------------------

const state = {
  aiResponseText: "",
}

// ---------------------------------------------------------------------------
// Hoisted mocks
// ---------------------------------------------------------------------------

const sendMessageAndWaitMock = vi.hoisted(() => vi.fn(async () => undefined))
const sendRichMessagesMock = vi.hoisted(() =>
  vi.fn(async () => ({ enqueued: 1, skipped: 0 })),
)
const executeRichActionsMock = vi.hoisted(() =>
  vi.fn(
    async (): Promise<RichActionExecutionResult> => ({
      executed: 0,
      failed: [],
    }),
  ),
)
const appendHistoryMock = vi.hoisted(() => vi.fn(async () => undefined))
const createAIProviderInstanceMock = vi.hoisted(() =>
  vi.fn(() => () => ({ type: "fake-model" })),
)
const createOpenaiCompatibleModelInstanceMock = vi.hoisted(() =>
  vi.fn(() => ({ type: "openai-compatible-model" })),
)
const getAIIntegrationInDBMock = vi.hoisted(() =>
  vi.fn(async () => ({
    id: "integration-1",
    apiKey: "key",
  })),
)
const findOpenaiCompatibleMock = vi.hoisted(() => vi.fn())
const emitMock = vi.hoisted(() => vi.fn(async () => undefined))
const warnMock = vi.hoisted(() => vi.fn())
const errorMock = vi.hoisted(() => vi.fn())
const richResponseFormatMock = vi.hoisted(() =>
  [
    "RICH RESPONSE FORMAT (REQUIRED):",
    "Output must be exactly one JSON object",
    "Do not repeat message text, summaries, explanations, or confirmations outside the JSON object",
    "Never answer with plain text in rich-response mode",
    "Quick reply example for an option-selection question",
    "Delay example as a complete response",
    '{"messages":[{"message":{"text":"First"}},3,{"message":{"text":"Second after 3s"}}],"actions":[]}',
    '"quick_replies"',
    'keep "actions": [] unless the user explicitly selected an option',
    "Do NOT use WhatsApp-native interactive/list/catalog/location payloads",
  ].join("\n"),
)

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

vi.mock("@chatbotx.io/ai", async (load) => ({
  ...(await load<typeof import("@chatbotx.io/ai")>()),
  aiProviders: { enum: { openai: "openai", gemini: "gemini" } },
  aiTimeouts: {
    aiTotal: 30_000,
    aiStep: 10_000,
    aiFirstChunk: 5000,
    aiChunk: 5000,
  },
  helpTexts: {
    richResponseFormat: richResponseFormatMock,
    unavailable: "Sorry, I cannot help right now.",
  },
  processStreamingText: vi.fn(async () => ({
    fullText: state.aiResponseText,
    messageCount: state.aiResponseText ? 1 : 0,
  })),
  systemFunctionNames: {
    webSearch: "web_search",
    connectUserToHuman: "connect_user_to_human",
    documentReader: "documentReader",
    imageReader: "imageReader",
    urlReader: "urlReader",
  },
  toolPrefixes: { enum: { sys: "sys", file: "file", fn: "fn", mcp: "mcp" } },
  toFinalStepTextStream: vi.fn((stream: unknown) => stream),
  toStepSeparatedTextStream: vi.fn((stream: unknown) => stream),
  toDedupedStepTextStream: vi.fn((stream: unknown) => stream),
  appendFabricationGuard: (p: string) => p,
  appendHandoffPolicy: (p: string) => p,
  appendKnowledgeBaseGuard: (p: string) => p,
  appendToolOutputGuard: (p: string) => p,
  appendUnavailableWebSearchPolicy: (p: string) => p,
}))

vi.mock("@chatbotx.io/ai/server", () => ({
  aiContextService: { appendHistory: appendHistoryMock },
  appendAIAgentActionToolProtocol: (p: string) => p,
  appendCustomerInputGuard: (p: string) => p,
  appendFabricationGuard: (p: string) => p,
  appendHandoffPolicy: (p: string) => p,
  appendKnowledgeBaseGuard: (p: string) => p,
  appendToolOutputGuard: (p: string) => p,
  appendUnavailableWebSearchPolicy: (p: string) => p,
  createAIProviderInstance: createAIProviderInstanceMock,
  createOpenaiCompatibleModelInstance: createOpenaiCompatibleModelInstanceMock,
  getAIIntegrationInDB: getAIIntegrationInDBMock,
  getAIToolset: vi.fn(async () => ({
    tools: {},
    cleanup: undefined,
    webSearchOmitReason: undefined,
  })),
  McpClient: vi.fn(),
  normalizeAuthorizedWebSearchDomains: (domains: string[]) => domains,
  normalizeMcpContent: vi.fn((c: unknown) => c),
}))

const platform = vi.hoisted(() => ({
  create: vi.fn(),
  findWorkspace: vi.fn().mockResolvedValue({
    aiPlatformEnabled: false,
    aiPlatformAutoReply: false,
  }),
}))
vi.mock("@chatbotx.io/ai/platform", () => ({
  createPlatformLanguageModel: platform.create,
}))
vi.mock("@chatbotx.io/business/ai-platform/runtime", () => ({
  recordPlatformBusinessOutcome: vi.fn(),
}))
vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: vi.fn(),
}))
vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { findById: platform.findWorkspace },
  integrationOpenaiCompatibleService: {
    findByWorkspaceIdAndId: findOpenaiCompatibleMock,
  },
}))

async function* emptyAsyncIterable() {
  // intentionally empty — fake textStream for tests
}

vi.mock("ai", async (load) => ({
  ...(await load<typeof import("ai")>()),
  streamText: vi.fn(async () => ({
    textStream: emptyAsyncIterable(),
    usage: Promise.resolve({ totalTokens: 0 }),
  })),
  isStepCount: vi.fn(() => () => false),
}))

vi.mock(
  "../src/integration/handlers/automated-response/replies",
  (importOriginal) => importOriginal(),
)

vi.mock("../src/integration/handlers/rich-response/message-sender", () => ({
  sendRichMessages: sendRichMessagesMock,
}))

vi.mock("../src/integration/handlers/rich-response/action-executor", () => ({
  executeRichActions: executeRichActionsMock,
}))

vi.mock("../src/integration/handlers/rich-response", (importOriginal) =>
  importOriginal(),
)

vi.mock("../../utils/message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
  sendMessageWithRender: vi.fn(async () => undefined),
}))

vi.mock("../src/integration/utils/message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
  sendMessageWithRender: vi.fn(async () => undefined),
}))

vi.mock("../src/chat/handlers/send-message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
  sendMessageWithRender: vi.fn(async () => undefined),
}))

vi.mock("../src/integration/handlers/automated-response/utils/message", () => ({
  sendMessageAndWait: sendMessageAndWaitMock,
}))

vi.mock("@chatbotx.io/variables", () => ({
  contactVariableService: {
    getAll: vi.fn(async () => []),
    replaceAll: vi.fn(async ({ text }: { text: string }) => text),
  },
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@chatbotx.io/worker-config")>()
  return {
    ...actual,
    integrationQueue: { add: vi.fn(async () => undefined) },
    chatQueue: { add: vi.fn(async () => undefined) },
  }
})

vi.mock("../src/trigger/services/handoff-executor.service", () => ({
  handoffExecutorService: { execute: vi.fn(async () => undefined) },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { warn: warnMock, error: errorMock, info: vi.fn(), debug: vi.fn() },
}))

vi.mock("@chatbotx.io/event-bus", () => ({
  emit: emitMock,
}))

vi.mock("../src/integration/handlers/contact", () => ({
  attachTagsByNames: vi.fn(async () => undefined),
  detachTagsByNames: vi.fn(async () => undefined),
}))

vi.mock(
  "../src/integration/handlers/automated-response/system-tools/document-reader",
  () => ({
    createDocumentReaderExecutor: vi.fn(() => vi.fn()),
  }),
)

vi.mock(
  "../src/integration/handlers/automated-response/system-tools/image-reader",
  () => ({
    createImageReaderExecutor: vi.fn(() => vi.fn()),
  }),
)

vi.mock(
  "../src/integration/handlers/automated-response/system-tools/url-reader",
  () => ({
    createUrlReaderExecutor: vi.fn(() => vi.fn()),
  }),
)

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

function makeAIAgent(overrides?: Partial<AIAgentModel>): AIAgentModel {
  return {
    id: "agent-1",
    workspaceId: "ws-1",
    name: "Test Agent",
    prompt: "You are a helpful assistant.",
    messages: [],
    isDefault: false,
    isRichResponse: true,
    tools: [],
    webSearchAuthorizedDomains: [],
    models: [{ provider: "openai", model: "gpt-4o" }] as AIAgentModel["models"],
    temperature: 0.7,
    maxOutputTokens: 1000,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as AIAgentModel
}

function makeConversation(
  overrides?: Partial<ConversationModel>,
): ConversationModel {
  return {
    id: "conv-1",
    workspaceId: "ws-1",
    contactId: "contact-1",
    channel: "webchat",
    status: "open",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ConversationModel
}

const baseProps = {
  conversation: makeConversation(),
  contactInbox: {
    id: "inbox-1",
    contactId: "contact-1",
    inboxId: "channel-inbox-1",
    channel: "webchat",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as ContactInboxModel,
  channel: "webchat",
  messages: [] as ModelMessage[],
  fileOnlyTrigger: false,
  defaultReplyFrequency: "allTime" as const,
  triggerMessageId: "msg-trigger-1",
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("replyByAI — rich mode routing", () => {
  beforeEach(() => {
    state.aiResponseText = ""
    createAIProviderInstanceMock.mockClear()
    createOpenaiCompatibleModelInstanceMock.mockClear()
    getAIIntegrationInDBMock.mockClear()
    getAIIntegrationInDBMock.mockResolvedValue({
      id: "integration-1",
      apiKey: "key",
    })
    findOpenaiCompatibleMock.mockClear()
    findOpenaiCompatibleMock.mockResolvedValue({
      id: "dynamic-1",
      autoReply: true,
      enabled: true,
      baseURL: "http://127.0.0.1:1234/v1",
      preset: "lmstudio",
      name: "Local",
    })
    sendMessageAndWaitMock.mockClear()
    sendRichMessagesMock.mockClear().mockResolvedValue({
      enqueued: 1,
      skipped: 0,
    })
    executeRichActionsMock.mockClear()
    appendHistoryMock.mockClear()
    emitMock.mockClear()
    warnMock.mockClear()
    vi.mocked(streamText).mockClear()
    vi.mocked(getAIToolset).mockClear()
  })

  test.each([
    true,
    false,
  ])("a direct tool send suppresses further output (rich=%s)", async (isRichResponse) => {
    const aiAgent = makeAIAgent({ isRichResponse })
    const onTerminalFailure = vi.fn()
    vi.mocked(processStreamingText).mockImplementationOnce(async (_, send) => {
      const options = vi.mocked(streamText).mock.calls[0]?.[0]
      await options?.onToolExecutionStart?.({} as never)
      const toolset = vi.mocked(getAIToolset).mock.calls[0]?.[0]
      const context = await toolset?.systemFunctionContextGetter?.()
      await context?.sendMessage?.("confirmed")
      await send("late", ["late"])
      return { fullText: "late", messageCount: 1 }
    })
    await expect(
      replyByAI({ ...baseProps, aiAgent, onTerminalFailure }),
    ).resolves.toMatchObject({
      responded: true,
      usedFallbackText: false,
    })
    expect(sendMessageAndWaitMock).toHaveBeenCalledOnce()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(appendHistoryMock).toHaveBeenCalledOnce()
    expect(onTerminalFailure).not.toHaveBeenCalled()
  })

  test("a handoff followed by a failed tool step cannot start another agent", async () => {
    const aiAgent = makeAIAgent({
      isRichResponse: false,
      tools: ["sys:connect_user_to_human", "sys:web_search", "file:kb"],
    })
    const onTerminalFailure = vi.fn()
    vi.mocked(processStreamingText).mockImplementationOnce(async () => {
      const options = vi.mocked(streamText).mock.calls[0]?.[0]
      await options?.onToolExecutionStart?.({} as never)
      const toolset = vi.mocked(getAIToolset).mock.calls[0]?.[0]
      const context = await toolset?.systemFunctionContextGetter?.()
      await toolset?.systemToolExecutors?.connect_user_to_human?.(
        {
          reason: "user_requested_human",
          requestedBy: "user",
          requiresConfirmation: false,
        },
        context ?? null,
      )
      await options?.onError?.({ error: "interrupted" })
      return { fullText: "", messageCount: 0 }
    })
    await expect(
      replyByAI({
        ...baseProps,
        aiAgent,
        onTerminalFailure,
        allowedSystemFunctionIds: ["connect_user_to_human"],
      }),
    ).rejects.toThrow("Agent stream interrupted after dispatch")
    expect(handoffExecutorService.execute).toHaveBeenCalledOnce()
    expect(streamText).toHaveBeenCalledOnce()
    expect(onTerminalFailure).toHaveBeenCalledOnce()
  })

  test.each([
    true,
    false,
  ])("drops buffered text after an SDK replay (rich=%s)", async (isRichResponse) => {
    const aiAgent = makeAIAgent({ isRichResponse })
    const onTerminalFailure = vi.fn()
    const replay = new AiPlatformError("callReplayed")
    vi.mocked(processStreamingText).mockImplementationOnce(async (_, send) => {
      await vi
        .mocked(streamText)
        .mock.calls[0]?.[0].onError?.({ error: replay })
      await send("late", ["late"])
      return { fullText: "late", messageCount: 1 }
    })
    await expect(
      replyByAI({ ...baseProps, aiAgent, onTerminalFailure }),
    ).rejects.toBe(replay)
    expect(onTerminalFailure).toHaveBeenCalledOnce()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
  })

  test.each([
    true,
    false,
  ])("a stream failure before any dispatch still allows fallback (rich=%s)", async (isRichResponse) => {
    const aiAgent = makeAIAgent({ isRichResponse })
    const onTerminalFailure = vi.fn()
    vi.mocked(processStreamingText).mockRejectedValueOnce(
      new Error("connection lost"),
    )
    await expect(
      replyByAI({ ...baseProps, aiAgent, onTerminalFailure }),
    ).resolves.toBeNull()
    expect(onTerminalFailure).not.toHaveBeenCalled()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
  })

  test("a tool that starts during stream consumption prevents fallback on empty rich output", async () => {
    const onTerminalFailure = vi.fn()
    const aiAgent = makeAIAgent({
      isRichResponse: true,
      models: [
        { provider: "openai", model: "first" },
        { provider: "openai", model: "second" },
      ],
    })
    vi.mocked(processStreamingText).mockImplementationOnce(async () => {
      const start =
        vi.mocked(streamText).mock.calls[0]?.[0].onToolExecutionStart
      await start?.({} as never)
      return { fullText: "", messageCount: 0 }
    })
    await expect(
      replyByAI({ ...baseProps, aiAgent, onTerminalFailure }),
    ).rejects.toThrow("AI tool executed without a usable rich response")
    expect(onTerminalFailure).toHaveBeenCalledOnce()
    expect(streamText).toHaveBeenCalledOnce()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
  })

  test.each([
    true,
    false,
  ])("replay reported by the SDK stops outer fallback (rich=%s)", async (isRichResponse) => {
    const onTerminalFailure = vi.fn()
    const aiAgent = makeAIAgent({ isRichResponse })
    vi.mocked(processStreamingText).mockImplementationOnce(async () => {
      const onError = vi.mocked(streamText).mock.calls[0]?.[0].onError
      await onError?.({ error: new AiPlatformError("callReplayed") })
      return { fullText: "", messageCount: 0 }
    })
    await expect(
      replyByAI({ ...baseProps, aiAgent, onTerminalFailure }),
    ).rejects.toMatchObject({ reason: "callReplayed" })
    expect(onTerminalFailure).toHaveBeenCalledOnce()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
  })

  test.each([
    true,
    false,
  ])("a refused follow-up after a tool stops router fallback (rich=%s)", async (isRichResponse) => {
    const onTerminalFailure = vi.fn()
    const aiAgent = makeAIAgent({ isRichResponse })
    vi.mocked(processStreamingText).mockImplementationOnce(async () => {
      const options = vi.mocked(streamText).mock.calls[0]?.[0]
      await options?.onToolExecutionStart?.({} as never)
      await options?.onError?.({
        error: new AiPlatformError("creditsExhausted"),
      })
      return { fullText: "", messageCount: 0 }
    })
    await expect(
      replyByAI({ ...baseProps, aiAgent, onTerminalFailure }),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
    expect(onTerminalFailure).toHaveBeenCalledOnce()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
  })

  test.each([
    true,
    false,
  ])("a thrown replay reaches the router without switching models (rich=%s)", async (isRichResponse) => {
    const onTerminalFailure = vi.fn()
    const aiAgent = makeAIAgent({
      isRichResponse,
      models: [
        { provider: "openai", model: "first" },
        { provider: "gemini", model: "second" },
      ],
    })
    const replay = new AiPlatformError("callReplayed")
    vi.mocked(processStreamingText).mockRejectedValueOnce(replay)
    await expect(
      replyByAI({ ...baseProps, aiAgent, onTerminalFailure }),
    ).rejects.toBe(replay)
    expect(streamText).toHaveBeenCalledOnce()
    expect(onTerminalFailure).toHaveBeenCalledOnce()
  })

  test("a failed plain-text send stops outer fallback", async () => {
    platform.findWorkspace.mockResolvedValueOnce({
      aiPlatformEnabled: true,
      aiPlatformAutoReply: true,
    })
    platform.create.mockResolvedValueOnce({
      model: { modelId: "default" },
      provider: "openai",
      modelId: "default",
    })
    const onTerminalFailure = vi.fn()
    const aiAgent = makeAIAgent({ isRichResponse: false })
    const error = new Error("delivery unconfirmed")
    sendMessageAndWaitMock.mockRejectedValueOnce(error)
    vi.mocked(processStreamingText).mockImplementationOnce(async (_, send) => {
      await send("hello", ["hello"])
      return { fullText: "hello", messageCount: 1 }
    })
    await expect(
      replyByAI({ ...baseProps, aiAgent, onTerminalFailure }),
    ).rejects.toBe(error)
    expect(sendMessageAndWaitMock).toHaveBeenCalledOnce()
    expect(onTerminalFailure).toHaveBeenCalledOnce()
    expect(recordPlatformBusinessOutcome).toHaveBeenCalledExactlyOnceWith(
      "sendFailed",
    )
    expect(getAIIntegrationInDBMock).not.toHaveBeenCalled()
  })

  test.each([
    { model: "gpt-4o", domains: [], available: true },
    { model: "gpt-4o", domains: ["example.org"], available: true },
    { model: "gpt-4o-mini", domains: ["example.org"], available: false },
  ])("a pre-tool refusal lets BYOK apply its own search policy for $model with $domains", async ({
    model,
    domains,
    available,
  }) => {
    platform.findWorkspace.mockResolvedValueOnce({
      aiPlatformEnabled: true,
      aiPlatformAutoReply: true,
    })
    platform.create.mockResolvedValueOnce({
      model: { modelId: "managed" },
      provider: "openai",
      modelId: "managed",
    })
    const webSearch = vi.fn(() => ({ type: "provider" }))
    createAIProviderInstanceMock.mockReturnValueOnce(
      Object.assign(() => ({ type: "byok" }), { tools: { webSearch } }),
    )
    const onTerminalFailure = vi.fn()
    const aiAgent = makeAIAgent({
      models: [{ provider: "openai", model }],
      tools: ["sys:web_search"],
      webSearchAuthorizedDomains: domains,
      isRichResponse: false,
    })
    vi.mocked(processStreamingText).mockImplementationOnce(async () => {
      await vi.mocked(streamText).mock.calls[0]?.[0].onError?.({
        error: new AiPlatformError("creditsExhausted"),
      })
      return { fullText: "", messageCount: 0 }
    })
    state.aiResponseText = "BYOK"
    await expect(
      replyByAI({ ...baseProps, aiAgent, onTerminalFailure }),
    ).resolves.toMatchObject({
      provider: "openai",
      modelId: model,
      responded: true,
    })
    expect(streamText).toHaveBeenCalledTimes(2)
    expect(vi.mocked(streamText).mock.calls[0]?.[0].toolChoice).toBe("none")
    expect(vi.mocked(streamText).mock.calls[1]?.[0].toolChoice).toBe(
      available ? "auto" : "none",
    )
    expect(webSearch).toHaveBeenCalledTimes(available ? 1 : 0)
    expect(onTerminalFailure).not.toHaveBeenCalled()
  })

  test("an old agent follows the current chat default on each workspace reply", async () => {
    const aiAgent = makeAIAgent({ isRichResponse: false })
    state.aiResponseText = "Hello"
    for (const modelId of ["first", "second"]) {
      platform.findWorkspace.mockResolvedValueOnce({
        aiPlatformEnabled: true,
        aiPlatformAutoReply: true,
      })
      platform.create.mockResolvedValueOnce({
        model: { modelId },
        provider: "openai",
        modelId,
      })
      await expect(replyByAI({ ...baseProps, aiAgent })).resolves.toMatchObject(
        {
          provider: "aiPlatform",
          modelId,
          responded: true,
        },
      )
      expect(platform.create).toHaveBeenLastCalledWith(
        expect.objectContaining({ workspaceId: "ws-1", modelId: "" }),
      )
    }
    expect(getAIIntegrationInDBMock).not.toHaveBeenCalled()
    expect(aiAgent.models).toEqual([{ provider: "openai", model: "gpt-4o" }])
    await expect(replyByAI({ ...baseProps, aiAgent })).resolves.toMatchObject({
      provider: "openai",
      modelId: "gpt-4o",
    })
    expect(streamText).toHaveBeenCalledTimes(3)
  })

  test("two stale Platform aliases that resolve to the same model only call it once before BYOK", async () => {
    platform.findWorkspace.mockResolvedValueOnce({
      aiPlatformEnabled: true,
      aiPlatformAutoReply: true,
    })
    platform.create.mockResolvedValue({
      model: { modelId: "default" },
      provider: "openai",
      modelId: "default",
    })
    const aiAgent = makeAIAgent({
      isRichResponse: false,
      models: [
        { provider: "openai", model: "byok" },
        { kind: "aiPlatform", model: "gone" },
        { kind: "aiPlatform", model: "" },
      ],
    })
    state.aiResponseText = "BYOK"
    vi.mocked(streamText).mockRejectedValueOnce(
      new Error("provider unavailable"),
    )
    await expect(replyByAI({ ...baseProps, aiAgent })).resolves.toMatchObject({
      provider: "openai",
      modelId: "byok",
    })
    expect(streamText).toHaveBeenCalledTimes(2)
    expect(streamText).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ model: { modelId: "default" } }),
    )
    expect(getAIIntegrationInDBMock).toHaveBeenCalledOnce()
  })

  test("rich mode appends strict JSON contract with quick reply example", async () => {
    state.aiResponseText = JSON.stringify({
      messages: [{ message: { text: "Hello!" } }],
      actions: [],
    })

    await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    const systemPrompt = vi.mocked(streamText).mock.calls[0]?.[0].instructions

    expect(systemPrompt).toContain("RICH RESPONSE FORMAT (REQUIRED)")
    expect(systemPrompt).toContain("Output must be exactly one JSON object")
    expect(systemPrompt).toContain(
      "Do not repeat message text, summaries, explanations, or confirmations outside the JSON object",
    )
    expect(systemPrompt).toContain(
      "Never answer with plain text in rich-response mode",
    )
    expect(systemPrompt).toContain(
      "Quick reply example for an option-selection question",
    )
    expect(systemPrompt).toContain("Delay example as a complete response")
    expect(systemPrompt).toContain(
      '{"messages":[{"message":{"text":"First"}},3,{"message":{"text":"Second after 3s"}}],"actions":[]}',
    )
    expect(systemPrompt).toContain('"quick_replies"')
    expect(systemPrompt).toContain(
      'keep "actions": [] unless the user explicitly selected an option',
    )
    expect(systemPrompt).toContain(
      "Do NOT use WhatsApp-native interactive/list/catalog/location payloads",
    )
  })

  test("valid JSON response → sendRichMessages + executeRichActions called, responded: true", async () => {
    state.aiResponseText = JSON.stringify({
      messages: [{ message: { text: "Hello!" } }],
      actions: [{ action: "add_tag", tag_name: "lead" }],
    })

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(result?.responded).toBe(true)
    expect(sendRichMessagesMock).toHaveBeenCalledOnce()
    expect(sendRichMessagesMock).toHaveBeenCalledWith(
      expect.any(Array),
      expect.any(Object),
      expect.objectContaining({
        conversationId: baseProps.conversation.id,
        messageId: baseProps.triggerMessageId,
        responseType: "ai_agent",
        workspaceId: baseProps.conversation.workspaceId,
      }),
    )
    expect(executeRichActionsMock).toHaveBeenCalledOnce()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(appendHistoryMock).toHaveBeenCalledOnce()
  })

  test("a late failure after dispatch cannot replay the reply on a second provider", async () => {
    const onTerminalFailure = vi.fn()
    state.aiResponseText = JSON.stringify({
      messages: [{ message: { text: "Hello!" } }],
      actions: [],
    })
    appendHistoryMock.mockRejectedValueOnce(new Error("history unavailable"))
    await expect(
      replyByAI({
        ...baseProps,
        onTerminalFailure,
        aiAgent: makeAIAgent({
          models: [
            { provider: "openai", model: "first" },
            { provider: "gemini", model: "second" },
          ],
        }),
      }),
    ).rejects.toThrow("history unavailable")
    expect(onTerminalFailure).toHaveBeenCalledOnce()
    expect(sendRichMessagesMock).toHaveBeenCalledOnce()
    expect(streamText).toHaveBeenCalledOnce()
  })

  test("plain_text AI response → sendMessageAndWait called, responded: true", async () => {
    state.aiResponseText = "I can help you with that!"

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(result?.responded).toBe(true)
    expect(sendMessageAndWaitMock).toHaveBeenCalledWith(
      "conv-1",
      "I can help you with that!",
      expect.objectContaining({
        messageId: baseProps.triggerMessageId,
        responseType: "ai_agent",
        workspaceId: baseProps.conversation.workspaceId,
      }),
    )
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(executeRichActionsMock).not.toHaveBeenCalled()
    expect(appendHistoryMock).toHaveBeenCalledOnce()
  })

  test("schema_error JSON response → null returned, no messages sent", async () => {
    // Valid JSON but wrong schema (missing messages AND actions)
    state.aiResponseText = JSON.stringify({ unrelated_key: "value" })

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(result).toBeNull()
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
  })

  test("missing triggerMessageId → rich mode disabled warning logged", async () => {
    state.aiResponseText = "Some streaming response"

    await replyByAI({
      ...baseProps,
      triggerMessageId: undefined,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "missing_rich_response_execution_id" }),
      expect.any(String),
    )
  })

  test("isRichResponse=false → normal streaming path, rich modules not called", async () => {
    state.aiResponseText = "Plain streaming text"

    await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: false }),
    })

    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(executeRichActionsMock).not.toHaveBeenCalled()
  })

  test("valid JSON actions-only response → sendRichMessages not called, executeRichActions called", async () => {
    state.aiResponseText = JSON.stringify({
      actions: [{ action: "add_tag", tag_name: "hot-lead" }],
    })
    executeRichActionsMock.mockResolvedValueOnce({ executed: 1, failed: [] })

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(result?.responded).toBe(true)
    expect(executeRichActionsMock).toHaveBeenCalledOnce()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(emitMock).toHaveBeenCalledWith(
      "analytics:dashboard",
      expect.objectContaining({
        eventType: "message:bot_received",
        hasResponse: true,
        messageId: baseProps.triggerMessageId,
        result: "success",
        routeType: "agent",
        channel: "webchat",
        inboxId: "channel-inbox-1",
      }),
    )
  })

  test("valid JSON messages skipped with no actions → null returned for fallback", async () => {
    state.aiResponseText = JSON.stringify({
      messages: [
        {
          message: {
            text: "This message cannot be converted for the channel.",
          },
        },
      ],
      actions: [],
    })
    sendRichMessagesMock.mockResolvedValueOnce({ enqueued: 0, skipped: 1 })
    executeRichActionsMock.mockResolvedValueOnce({ executed: 0, failed: [] })

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(result).toBeNull()
    expect(sendRichMessagesMock).toHaveBeenCalledOnce()
    expect(executeRichActionsMock).toHaveBeenCalledOnce()
    expect(appendHistoryMock).not.toHaveBeenCalled()
  })

  test("actions-only response with no executed actions → null returned for fallback", async () => {
    state.aiResponseText = JSON.stringify({
      actions: [{ action: "send_flow", flow_id: "missing-flow" }],
    })
    executeRichActionsMock.mockResolvedValueOnce({
      executed: 0,
      failed: [{ action: "send_flow", reason: "Flow not found" }],
    })

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    expect(result).toBeNull()
    expect(sendRichMessagesMock).not.toHaveBeenCalled()
    expect(appendHistoryMock).not.toHaveBeenCalled()
    expect(warnMock).toHaveBeenCalledWith(
      expect.objectContaining({
        executionId: baseProps.triggerMessageId,
      }),
      "[rich-response] action-only response failed without sending messages",
    )
  })

  test("empty plain_text response → no message sent, null returned", async () => {
    state.aiResponseText = "   " // whitespace only, not a valid JSON

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({ isRichResponse: true }),
    })

    // whitespace-only text: parseRichResponse returns plain_text but text.trim() is empty
    // → no sendMessageAndWait, falls through to null
    expect(sendMessageAndWaitMock).not.toHaveBeenCalled()
    expect(result).toBeNull()
  })
})

describe("replyByAI — OpenAI-compatible provider routing", () => {
  beforeEach(() => {
    state.aiResponseText = ""
    createAIProviderInstanceMock.mockClear()
    createOpenaiCompatibleModelInstanceMock.mockClear()
    getAIIntegrationInDBMock.mockClear()
    getAIIntegrationInDBMock.mockResolvedValue({
      id: "integration-1",
      apiKey: "key",
    })
    findOpenaiCompatibleMock.mockClear()
    findOpenaiCompatibleMock.mockResolvedValue({
      id: "dynamic-1",
      autoReply: true,
      enabled: true,
      baseURL: "http://127.0.0.1:1234/v1",
      preset: "lmstudio",
      name: "Local",
    })
    appendHistoryMock.mockClear()
    vi.mocked(streamText).mockClear()
  })

  test("runs an enabled auto-reply OpenAI-compatible provider", async () => {
    state.aiResponseText = "Hello from compatible"

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: false,
        models: [
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
        ] as AIAgentModel["models"],
      }),
    })

    expect(result?.provider).toBe("openaiCompatible")
    expect(findOpenaiCompatibleMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "dynamic-1",
    })
    expect(createOpenaiCompatibleModelInstanceMock).toHaveBeenCalledWith({
      integration: expect.objectContaining({ id: "dynamic-1" }),
      modelId: "local-model",
    })
    expect(getAIIntegrationInDBMock).not.toHaveBeenCalled()
    expect(streamText).toHaveBeenCalledWith(
      expect.objectContaining({
        model: { type: "openai-compatible-model" },
      }),
    )
  })

  test("skips OpenAI-compatible provider when auto reply is disabled and falls back to native provider", async () => {
    state.aiResponseText = "Hello from native"
    findOpenaiCompatibleMock.mockResolvedValueOnce({
      id: "dynamic-1",
      autoReply: false,
      enabled: true,
    })

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: false,
        models: [
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
          { provider: "openai", model: "gpt-4o" },
        ] as AIAgentModel["models"],
      }),
    })

    expect(result?.provider).toBe("openai")
    expect(createOpenaiCompatibleModelInstanceMock).not.toHaveBeenCalled()
    expect(getAIIntegrationInDBMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      provider: "openai",
      autoReply: true,
    })
    expect(createAIProviderInstanceMock).toHaveBeenCalled()
  })

  test("keeps native provider priority when native provider appears first", async () => {
    state.aiResponseText = "Hello from native"

    const result = await replyByAI({
      ...baseProps,
      aiAgent: makeAIAgent({
        isRichResponse: false,
        models: [
          { provider: "openai", model: "gpt-4o" },
          {
            kind: "openaiCompatible",
            integrationId: "dynamic-1",
            model: "local-model",
          },
        ] as AIAgentModel["models"],
      }),
    })

    expect(result?.provider).toBe("openai")
    expect(findOpenaiCompatibleMock).not.toHaveBeenCalled()
    expect(createOpenaiCompatibleModelInstanceMock).not.toHaveBeenCalled()
    expect(createAIProviderInstanceMock).toHaveBeenCalled()
  })
})
