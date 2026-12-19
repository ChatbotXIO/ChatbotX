import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { beforeEach, describe, expect, test, vi } from "vitest"

/**
 * An AI Agent's AI Platform entry summarizes through the platform factory
 * (so the summary is charged in AI credits); a refusal hands over to the next
 * entry, and with none left the old summary is kept.
 */

const mocks = vi.hoisted(() => ({
  createAIModelInstance: vi.fn(),
  createPlatformLanguageModel: vi.fn(),
  generateText: vi.fn(),
  getCachedAIIntegration: vi.fn(),
  getOpenaiCompatibleAutoReplyIntegrationInDB: vi.fn(),
}))

vi.mock("ai", () => ({ generateText: mocks.generateText }))
vi.mock("../src/server/cache", () => ({
  getCachedAIIntegration: mocks.getCachedAIIntegration,
}))
vi.mock("../src/server/factory", () => ({
  createAIModelInstance: mocks.createAIModelInstance,
  getOpenaiCompatibleAutoReplyIntegrationInDB:
    mocks.getOpenaiCompatibleAutoReplyIntegrationInDB,
  getOpenaiCompatibleIntegrationInDB: vi.fn(),
}))
vi.mock("../src/server/openai-compatible", () => ({
  createOpenaiCompatibleModelInstance: vi.fn(),
}))
vi.mock("../src/server/platform/language-model", () => ({
  createPlatformLanguageModel: mocks.createPlatformLanguageModel,
}))

const { summarizeConversation } = await import(
  "../src/server/services/summarizer"
)

const messages = [{ role: "user", content: "Hello" }]
const chain = [
  { kind: "aiPlatform" as const, model: "" },
  { provider: "openai" as const, model: "gpt-5.4-mini" },
]

describe("summarizeConversation with an AI Platform entry", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createPlatformLanguageModel.mockResolvedValue({
      model: "platform-model",
      modelId: "gpt-mini",
      provider: "openai",
    })
    mocks.getCachedAIIntegration.mockResolvedValue({ id: "openai-int" })
    mocks.createAIModelInstance.mockReturnValue("openai-model")
    mocks.getOpenaiCompatibleAutoReplyIntegrationInDB.mockResolvedValue(null)
  })

  test("summarizes on AI Platform (the charged model) when it comes first", async () => {
    mocks.generateText.mockResolvedValue({ text: " Summary " })

    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: chain,
      }),
    ).resolves.toBe("Summary")
    expect(mocks.createPlatformLanguageModel).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      step: { stepType: "aiGenerateText" },
      modelId: "",
    })
    expect(mocks.generateText).toHaveBeenCalledWith(
      expect.objectContaining({ model: "platform-model" }),
    )
  })

  test("no credits: the next model of the chain summarizes", async () => {
    mocks.generateText
      .mockRejectedValueOnce(new AiPlatformError("creditsExhausted"))
      .mockResolvedValue({ text: "From OpenAI" })

    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: chain,
      }),
    ).resolves.toBe("From OpenAI")
    expect(mocks.generateText).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "openai-model" }),
    )
  })

  test("AI Platform turned off: skipped without a call", async () => {
    mocks.createPlatformLanguageModel.mockRejectedValue(
      new AiPlatformError("workspaceDisabled"),
    )
    mocks.generateText.mockResolvedValue({ text: "From OpenAI" })

    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: chain,
      }),
    ).resolves.toBe("From OpenAI")
    expect(mocks.generateText).toHaveBeenCalledTimes(1)
  })

  test("nothing usable: the old summary is kept", async () => {
    mocks.getCachedAIIntegration.mockResolvedValue(null)
    mocks.generateText.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )

    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        existingSummary: "Old",
        preferredModels: [{ kind: "aiPlatform", model: "" }],
      }),
    ).resolves.toBe("Old")
  })
})
