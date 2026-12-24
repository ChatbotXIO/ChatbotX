import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import type {
  AIAgentModel,
  ContactInboxModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { type ModelMessage, streamText } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"

const state = {
  aiResponseText: "Hello from AI",
}

const appendHistoryMock = vi.hoisted(() => vi.fn(async () => undefined))
const getAllVariablesMock = vi.hoisted(() => vi.fn(async () => []))
const createAIModelInstanceMock = vi.hoisted(() =>
  vi.fn(() => ({ type: "native-model" })),
)
const createOpenaiCompatibleModelInstanceMock = vi.hoisted(() =>
  vi.fn(() => ({ type: "openai-compatible-model" })),
)
const findAIIntegrationMock = vi.hoisted(() =>
  vi.fn(async () => ({ id: "native-integration" })),
)
const findOpenaiCompatibleMock = vi.hoisted(() => vi.fn())
const workerLoggerMock = vi.hoisted(() => ({
  debug: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/ai")>()),
  aiTimeouts: {
    aiTotal: 30_000,
    aiStep: 10_000,
    aiFirstChunk: 5000,
    aiChunk: 5000,
  },
  helpTexts: {
    fallbackLookup: "I found something, but cannot summarize it yet.",
    fileSearchDescription: "Search files",
    fileSearchQueryDescription: "Query",
    fileSearchNoResult: "No result",
    fileSearchFoundPrefix: "Found",
  },
  processStreamingText: vi.fn(async () => ({ fullText: state.aiResponseText })),
  toolPrefixes: { enum: { file: "file", fn: "fn", mcp: "mcp", sys: "sys" } },
  toDedupedStepTextStream: vi.fn((stream: unknown) => stream),
}))

vi.mock("@chatbotx.io/ai/server", () => ({
  aiContextService: { appendHistory: appendHistoryMock },
  aiIntegrationService: { findBy: findAIIntegrationMock },
  appendCustomerInputGuard: (prompt: string) => prompt,
  appendFabricationGuard: (prompt: string) => prompt,
  appendKnowledgeBaseGuard: (prompt: string) => prompt,
  appendToolOutputGuard: (prompt: string) => prompt,
  createAIModelInstance: createAIModelInstanceMock,
  createOpenaiCompatibleModelInstance: createOpenaiCompatibleModelInstanceMock,
  getAIToolset: vi.fn(async () => ({ tools: {}, cleanup: vi.fn() })),
  McpClient: vi.fn(),
  normalizeMcpContent: vi.fn((content: unknown) => content),
}))

const createPlatformLanguageModelMock = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/ai/platform", () => ({
  createPlatformLanguageModel: createPlatformLanguageModelMock,
}))

vi.mock("@chatbotx.io/business", () => ({
  integrationOpenaiCompatibleService: {
    findByWorkspaceIdAndId: findOpenaiCompatibleMock,
  },
}))

vi.mock("../src/lib/logger", () => ({ logger: workerLoggerMock }))

const logProviderErrorMock = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: logProviderErrorMock,
}))

vi.mock("@chatbotx.io/variables", () => ({
  contactVariableService: {
    getAll: getAllVariablesMock,
    replaceAll: vi.fn(async ({ text }: { text: string }) => text),
  },
}))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  streamText: vi.fn(async () => ({ textStream: [] })),
  isStepCount: vi.fn(() => () => false),
}))

const { runAIAgentRunner } = await import(
  "../src/integration/handlers/shared/ai-agent-runner"
)

function makeAIAgent(overrides?: Partial<AIAgentModel>): AIAgentModel {
  return {
    id: "agent-1",
    workspaceId: "ws-1",
    name: "Test Agent",
    prompt: "You are helpful.",
    messages: [],
    isDefault: false,
    isRichResponse: false,
    tools: [],
    webSearchAuthorizedDomains: [],
    models: [{ provider: "openai", model: "gpt-5.4-mini" }],
    temperature: 0.7,
    maxOutputTokens: 1000,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as AIAgentModel
}

const contactInbox = { sourceId: "src-1" } as ContactInboxModel

function makeConversation(): ConversationModel {
  return {
    id: "conv-1",
    workspaceId: "ws-1",
    contactId: "contact-1",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as ConversationModel
}

describe("AI agent runner: a Text Agent step on the AI Platform", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.aiResponseText = "Hello from AI"
    createPlatformLanguageModelMock.mockResolvedValue({
      model: { type: "platform-model" },
      modelId: "gpt-mini",
      provider: "openai",
    })
  })

  test("runs the step's AI Platform model (\"\" = default) instead of the agent's chain", async () => {
    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent(),
      conversation: makeConversation(),
      contactInbox,
      messages: [] as ModelMessage[],
      preferredModel: { kind: "aiPlatform", model: "" },
    })

    expect(createPlatformLanguageModelMock).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      step: { stepType: "aiGenerateTextAgent" },
      modelId: "",
    })
    expect(findAIIntegrationMock).not.toHaveBeenCalled()
    expect(streamText).toHaveBeenCalledWith(
      expect.objectContaining({ model: { type: "platform-model" } }),
    )
    expect(result).toMatchObject({
      responded: true,
      provider: "aiPlatform",
      modelId: "gpt-mini",
    })
  })

  test("deduplicates text across real step boundaries", async () => {
    const real =
      await vi.importActual<typeof import("@chatbotx.io/ai")>("@chatbotx.io/ai")
    const mocks = await import("@chatbotx.io/ai")
    vi.mocked(mocks.toDedupedStepTextStream).mockImplementationOnce(
      real.toDedupedStepTextStream,
    )
    vi.mocked(mocks.processStreamingText).mockImplementationOnce(
      real.processStreamingText,
    )
    const answer = "The delivery date is next Friday."
    const stream = [answer, answer, "See you then."].flatMap((text) => [
      { type: "start-step" },
      { type: "text-delta", text },
      { type: "finish-step" },
    ])
    vi.mocked(streamText).mockImplementationOnce((() => ({
      stream,
    })) as unknown as typeof streamText)
    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent(),
      conversation: makeConversation(),
      contactInbox,
      messages: [],
      preferredModel: { kind: "aiPlatform", model: "" },
    })
    expect(result?.fullText).toBe([answer, "See you then."].join("\n\n"))
  })

  test("a refusal while building the model is thrown to the step, not swallowed", async () => {
    createPlatformLanguageModelMock.mockRejectedValue(
      new AiPlatformError("capabilityUnavailable"),
    )

    await expect(
      runAIAgentRunner({
        aiAgent: makeAIAgent(),
        conversation: makeConversation(),
        contactInbox,
        messages: [] as ModelMessage[],
        preferredModel: { kind: "aiPlatform", model: "" },
      }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
  })

  test("a failed stream cannot commit its partial text to history", async () => {
    vi.mocked(streamText).mockImplementationOnce(((options: {
      onError: (event: { error: unknown }) => void
    }) => {
      options.onError({ error: new Error("interrupted") })
      return { stream: [] }
    }) as unknown as typeof streamText)
    state.aiResponseText = "incomplete answer"

    await expect(
      runAIAgentRunner({
        aiAgent: makeAIAgent(),
        conversation: makeConversation(),
        contactInbox,
        messages: [] as ModelMessage[],
        preferredModel: { kind: "aiPlatform", model: "" },
      }),
    ).rejects.toThrow("interrupted")
    expect(appendHistoryMock).not.toHaveBeenCalled()
  })

  test("no credits (refused inside the stream) is thrown to the step", async () => {
    vi.mocked(streamText).mockImplementationOnce(((options: {
      onError: (event: { error: unknown }) => void
    }) => {
      options.onError({ error: new AiPlatformError("creditsExhausted") })
      return { stream: [] }
    }) as unknown as typeof streamText)
    state.aiResponseText = ""

    await expect(
      runAIAgentRunner({
        aiAgent: makeAIAgent(),
        conversation: makeConversation(),
        contactInbox,
        messages: [] as ModelMessage[],
        preferredModel: { kind: "aiPlatform", model: "" },
      }),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
  })
})

describe("AI agent runner: an AI Agent whose chain starts with AI Platform", () => {
  const chain = [
    { kind: "aiPlatform", model: "" },
    { provider: "openai", model: "gpt-5.4-mini" },
  ] as AIAgentModel["models"]

  beforeEach(() => {
    vi.clearAllMocks()
    state.aiResponseText = "Hello from AI"
    createPlatformLanguageModelMock.mockResolvedValue({
      model: { type: "platform-model" },
      modelId: "gpt-mini",
      provider: "openai",
    })
  })

  test.each([
    new DOMException("First chunk expired", "TimeoutError"),
    Object.assign(new Error("Too many requests"), { statusCode: 429 }),
    Object.assign(new Error("Unavailable"), { statusCode: 503 }),
  ])("falls back to BYOK before a tool runs on $message and commits only the final reply", async (error) => {
    vi.mocked(streamText).mockRejectedValueOnce(error)
    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({ models: chain }),
      conversation: makeConversation(),
      contactInbox,
      summary: "Ticket AZ482",
      messages: [{ role: "user", content: "Any update?" }],
    })
    expect(streamText).toHaveBeenCalledTimes(2)
    for (const [index, type] of ["platform-model", "native-model"].entries()) {
      expect(streamText).toHaveBeenNthCalledWith(
        index + 1,
        expect.objectContaining({
          model: { type },
          instructions: expect.stringContaining("Ticket AZ482"),
          messages: [{ role: "user", content: "Any update?" }],
        }),
      )
    }
    expect(result).toMatchObject({
      provider: "openai",
      fullText: "Hello from AI",
    })
    expect(appendHistoryMock).toHaveBeenCalledTimes(1)
  })

  test("a replay cannot spend a second time through a BYOK fallback", async () => {
    vi.mocked(streamText).mockRejectedValueOnce(
      new AiPlatformError("callReplayed"),
    )
    await expect(
      runAIAgentRunner({
        aiAgent: makeAIAgent({ models: chain }),
        conversation: makeConversation(),
        contactInbox,
        messages: [],
      }),
    ).rejects.toMatchObject({ reason: "callReplayed" })
    expect(findAIIntegrationMock).not.toHaveBeenCalled()
    expect(appendHistoryMock).not.toHaveBeenCalled()
  })

  test("answers on AI Platform when it can", async () => {
    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({ models: chain }),
      conversation: makeConversation(),
      contactInbox,
      messages: [] as ModelMessage[],
    })

    expect(result).toMatchObject({ responded: true, provider: "aiPlatform" })
    expect(findAIIntegrationMock).not.toHaveBeenCalled()
    expect(logProviderErrorMock).not.toHaveBeenCalled()
  })

  test("no credits: Error Log, then the next model answers", async () => {
    vi.mocked(streamText).mockImplementationOnce(((options: {
      onError: (event: { error: unknown }) => void
    }) => {
      options.onError({ error: new AiPlatformError("creditsExhausted") })
      return { stream: [] }
    }) as unknown as typeof streamText)

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({ models: chain }),
      conversation: makeConversation(),
      contactInbox,
      messages: [] as ModelMessage[],
    })

    expect(result).toMatchObject({
      responded: true,
      provider: "openai",
      modelId: "gpt-5.4-mini",
    })
    expect(logProviderErrorMock).toHaveBeenCalledTimes(1)
    expect(logProviderErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "ai-platform",
        workspaceId: "ws-1",
        contactId: "contact-1",
        sourceId: "src-1",
        error: expect.objectContaining({ reason: "creditsExhausted" }),
      }),
    )
  })

  test.each([
    "creditsExhausted",
    "platformBusy",
  ] as const)("a tool followed by %s must not run again on the next model", async (reason) => {
    const createAppointment = vi.fn()
    vi.mocked(streamText).mockImplementationOnce(((options: {
      onToolExecutionStart: () => void
      onError: (event: { error: unknown }) => void
    }) => {
      options.onToolExecutionStart()
      createAppointment()
      options.onError({ error: new AiPlatformError(reason) })
      return { stream: [] }
    }) as unknown as typeof streamText)
    await expect(
      runAIAgentRunner({
        aiAgent: makeAIAgent({ models: chain }),
        conversation: makeConversation(),
        contactInbox,
        messages: [],
      }),
    ).rejects.toMatchObject({ reason })
    expect(createAppointment).toHaveBeenCalledOnce()
    expect(streamText).toHaveBeenCalledOnce()
    expect(findAIIntegrationMock).not.toHaveBeenCalled()
    expect(appendHistoryMock).not.toHaveBeenCalled()
  })

  test("AI Platform turned off: Error Log, then the next model answers", async () => {
    createPlatformLanguageModelMock.mockRejectedValue(
      new AiPlatformError("workspaceDisabled"),
    )

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({ models: chain }),
      conversation: makeConversation(),
      contactInbox,
      messages: [] as ModelMessage[],
    })

    expect(result).toMatchObject({ responded: true, provider: "openai" })
    expect(logProviderErrorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({ reason: "workspaceDisabled" }),
      }),
    )
  })

  test("the whole chain refused: no reply", async () => {
    createPlatformLanguageModelMock.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )

    const result = await runAIAgentRunner({
      aiAgent: makeAIAgent({ models: [{ kind: "aiPlatform", model: "" }] }),
      conversation: makeConversation(),
      contactInbox,
      messages: [] as ModelMessage[],
    })

    expect(result).toBeNull()
  })
})
