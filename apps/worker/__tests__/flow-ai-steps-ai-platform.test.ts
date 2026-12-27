import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import type { AIGenerateTextSchema } from "@chatbotx.io/flow-config"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  buildAIMessages: vi.fn(),
  createPlatformLanguageModel: vi.fn(),
  findAIIntegration: vi.fn(),
  getAIToolset: vi.fn(),
  logStepProviderError: vi.fn(),
  processStreamingText: vi.fn(),
  resolveContactVariablesDeep: vi.fn(),
  saveResultToCustomField: vi.fn(),
  streamText: vi.fn(),
}))

vi.mock("@chatbotx.io/ai", () => ({
  helpTexts: {},
  processStreamingText: mocks.processStreamingText,
  toolPrefixes: { enum: {} },
}))
vi.mock("@chatbotx.io/ai/platform", () => ({
  createPlatformLanguageModel: mocks.createPlatformLanguageModel,
}))
vi.mock("@chatbotx.io/ai/server", () => ({
  aiIntegrationService: { findBy: mocks.findAIIntegration },
  createAIModelInstance: vi.fn(),
  createOpenaiCompatibleModelInstance: vi.fn(),
  getAIToolset: mocks.getAIToolset,
  McpClient: vi.fn(),
  normalizeMcpContent: vi.fn(),
}))
vi.mock("@chatbotx.io/business", () => ({
  integrationOpenaiCompatibleService: { findByWorkspaceIdAndId: vi.fn() },
}))
vi.mock("@chatbotx.io/database/errors", () => ({
  isMessageStorageError: () => false,
}))
vi.mock("@chatbotx.io/variables", () => ({
  resolveContactVariablesDeep: mocks.resolveContactVariablesDeep,
}))
vi.mock("ai", () => ({
  APICallError: { isInstance: () => false },
  streamText: mocks.streamText,
}))
vi.mock("../src/integration/utils/contact", () => ({
  saveResultToCustomField: mocks.saveResultToCustomField,
}))
vi.mock("../src/integration/handlers/flow-utils", () => ({
  logStepProviderError: mocks.logStepProviderError,
}))
vi.mock("../src/integration/handlers/shared/resolve-mcp-token", () => ({
  createMcpTokenResolver: vi.fn(),
}))
vi.mock("../src/integration/handlers/generate-text/messages", () => ({
  buildAIMessages: mocks.buildAIMessages,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn() },
}))

const { handleAIGenerateText } = await import(
  "../src/integration/handlers/generate-text"
)
const { resolveFlowAIModel } = await import(
  "../src/integration/handlers/shared/flow-ai-model-resolver"
)
const { aiErrorLogProvider } = await import(
  "../src/integration/handlers/shared/ai-error-log-provider"
)

const props = {
  contactInbox: { contactId: "contact-1", id: "contact-inbox-1" },
  conversation: {
    contactId: "contact-1",
    id: "conversation-1",
    workspaceId: "workspace-1",
  },
  step: {
    id: "step-1",
    maxOutputTokens: 500,
    model: "",
    outputFieldId: "field-1",
    provider: "aiPlatform",
    remember: false,
    states: [] as never,
    stepType: "aiGenerateText",
    temperature: 0.2,
    text: "Hello",
    tools: [],
  } satisfies AIGenerateTextSchema,
} as unknown as Parameters<typeof handleAIGenerateText>[0]

beforeEach(() => {
  vi.resetAllMocks()
  mocks.resolveContactVariablesDeep.mockImplementation(
    async (_contactId: string, value: unknown) => value,
  )
  mocks.buildAIMessages.mockResolvedValue([{ role: "user", content: "Hello" }])
  mocks.getAIToolset.mockResolvedValue({ tools: {}, cleanup: vi.fn() })
  mocks.createPlatformLanguageModel.mockResolvedValue({
    model: "platform-model",
    modelId: "gpt-mini",
    provider: "openai",
  })
  mocks.streamText.mockReturnValue({ textStream: [] })
  mocks.processStreamingText.mockResolvedValue({ fullText: "Hi there" })
})

describe("resolveFlowAIModel with aiPlatform", () => {
  test("builds the model through the AI Platform factory, never an integration row", async () => {
    const result = await resolveFlowAIModel({
      workspaceId: "workspace-1",
      provider: "aiPlatform",
      modelId: "",
      platformStep: { stepType: "aiExtractData", inputType: "file" },
    })

    expect(result).toEqual({ ok: true, model: "platform-model" })
    expect(mocks.createPlatformLanguageModel).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      step: { stepType: "aiExtractData", inputType: "file" },
      modelId: "",
    })
    expect(mocks.findAIIntegration).not.toHaveBeenCalled()
  })

  test("defaults to a chat step", async () => {
    await resolveFlowAIModel({
      workspaceId: "workspace-1",
      provider: "aiPlatform",
      modelId: "gpt-mini",
    })

    expect(mocks.createPlatformLanguageModel).toHaveBeenCalledWith(
      expect.objectContaining({ step: { stepType: "aiGenerateText" } }),
    )
  })
})

describe("Generate Text on the AI Platform", () => {
  test("runs and saves the text", async () => {
    await expect(handleAIGenerateText(props)).resolves.toEqual({
      status: "success",
      result: null,
    })
    expect(mocks.createPlatformLanguageModel).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      modelId: "",
      step: { stepType: "aiGenerateText" },
    })
    expect(mocks.streamText).toHaveBeenCalledWith(
      expect.objectContaining({ model: "platform-model" }),
    )
  })

  test("a refusal before the run (workspace turned off) fails the step with the reason in the Error Log, no provider call", async () => {
    const refusal = new AiPlatformError("workspaceDisabled")
    mocks.createPlatformLanguageModel.mockRejectedValue(refusal)

    const result = await handleAIGenerateText(props)

    expect(result).toEqual({
      status: "error",
      errorMessage: "AI Platform is turned off for this workspace.",
      result: null,
    })
    expect(mocks.streamText).not.toHaveBeenCalled()
    expect(mocks.logStepProviderError).toHaveBeenCalledWith(
      "ai-platform",
      expect.anything(),
      refusal,
    )
  })

  test("no credits left (refused inside the model) fails the step with the reason, not retried", async () => {
    const refusal = new AiPlatformError("creditsExhausted")
    mocks.streamText.mockImplementation(
      (options: { onError: (event: { error: unknown }) => void }) => {
        options.onError({ error: refusal })
        return { textStream: [] }
      },
    )
    mocks.processStreamingText.mockResolvedValue({ fullText: "" })

    const result = await handleAIGenerateText(props)

    expect(result.status).toBe("error")
    expect(result).toMatchObject({
      errorMessage: expect.stringContaining("AI credits"),
    })
    expect(mocks.saveResultToCustomField).not.toHaveBeenCalled()
    expect(mocks.logStepProviderError).toHaveBeenCalledWith(
      "ai-platform",
      expect.anything(),
      refusal,
    )
  })

  test("the Error Log attributes AI Platform failures to ai-platform", () => {
    expect(aiErrorLogProvider("aiPlatform")).toBe("ai-platform")
  })
})
