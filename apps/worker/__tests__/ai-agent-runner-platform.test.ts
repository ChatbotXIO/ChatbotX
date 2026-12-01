import type {
  AIAgentModel,
  ConversationModel,
} from "@chatbotx.io/database/types"
import { type ModelMessage, streamText } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"

const state = {
  aiResponseText: "Hello from AI",
}

const processStreamingTextMock = vi.hoisted(() =>
  vi.fn(async () => ({ fullText: state.aiResponseText })),
)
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

vi.mock("@chatbotx.io/ai", () => ({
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
  processStreamingText: processStreamingTextMock,
  toolPrefixes: { enum: { file: "file", fn: "fn", mcp: "mcp", sys: "sys" } },
  toStepSeparatedTextStream: vi.fn((stream: unknown) => stream),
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
  findAiPlatformError: (error: unknown) =>
    error instanceof Error && error.name === "AiPlatformAdmissionError"
      ? error
      : null,
  getAIToolset: vi.fn(async () => ({ tools: {}, cleanup: vi.fn() })),
  McpClient: vi.fn(),
  normalizeMcpContent: vi.fn((content: unknown) => content),
}))

vi.mock("@chatbotx.io/business", () => ({
  integrationOpenaiCompatibleService: {
    findByWorkspaceIdAndId: findOpenaiCompatibleMock,
  },
}))

vi.mock("../src/lib/logger", () => ({ logger: workerLoggerMock }))

vi.mock("@chatbotx.io/variables", () => ({
  contactVariableService: {
    getAll: getAllVariablesMock,
    replaceAll: vi.fn(async ({ text }: { text: string }) => text),
  },
}))

vi.mock("ai", () => ({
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

function makeConversation(): ConversationModel {
  return {
    id: "conv-1",
    workspaceId: "ws-1",
    contactId: "contact-1",
    channel: "webchat",
    status: "open",
    createdAt: new Date(),
    updatedAt: new Date(),
  } as ConversationModel
}

const admissionError = () =>
  Object.assign(
    new Error("Platform AI provider is unavailable (notConfigured)"),
    {
      name: "AiPlatformAdmissionError",
      reason: "notConfigured",
    },
  )

const agent = makeAIAgent({
  models: [
    { provider: "openai", model: "gpt-5.4-mini" },
    { provider: "gemini", model: "gemini-3.5-flash" },
  ] as AIAgentModel["models"],
})

describe("AI agent runner with platform keys", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.aiResponseText = "Hello from AI"
    processStreamingTextMock.mockImplementation(async () => ({
      fullText: state.aiResponseText,
    }))
  })

  test("an unavailable platform provider (findBy → null) falls through to the next model", async () => {
    findAIIntegrationMock.mockImplementation(
      async ({ provider }: { provider: string }) =>
        provider === "openai" ? null : ({ id: "gemini-integration" } as never),
    )
    const result = await runAIAgentRunner({
      aiAgent: agent,
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })
    expect(result).toMatchObject({ provider: "gemini", responded: true })
    expect(createAIModelInstanceMock).toHaveBeenCalledTimes(1)
    expect(streamText).toHaveBeenCalledTimes(1)
  })

  test("an admission rejection while streaming falls through to the next model", async () => {
    findAIIntegrationMock.mockImplementation(
      async () => ({ id: "row" }) as never,
    )
    processStreamingTextMock
      .mockImplementationOnce(() => Promise.reject(admissionError()))
      .mockImplementationOnce(async () => ({ fullText: "from gemini" }))
    const result = await runAIAgentRunner({
      aiAgent: agent,
      conversation: makeConversation(),
      messages: [] as ModelMessage[],
    })
    expect(result).toMatchObject({
      provider: "gemini",
      fullText: "from gemini",
    })
    expect(workerLoggerMock.error).toHaveBeenCalledWith(
      expect.objectContaining({
        platformReason: "notConfigured",
        provider: "openai",
      }),
      expect.any(String),
    )
  })
})
