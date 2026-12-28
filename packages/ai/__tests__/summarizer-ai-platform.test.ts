import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { APICallError } from "ai"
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
  findWorkspace: vi.fn(),
}))

vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: vi.fn(async () => undefined),
}))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}))
vi.mock("@chatbotx.io/business/workspace", () => ({
  workspaceService: { findById: mocks.findWorkspace },
}))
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

const messages = [{ role: "user" as const, content: "Hello" }]
const chain = [
  { kind: "aiPlatform" as const, model: "" },
  { provider: "openai" as const, model: "gpt-5.4-mini" },
]

describe("summarizeConversation with an AI Platform entry", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findWorkspace.mockResolvedValue({ aiPlatformAutoReply: true })
    mocks.createPlatformLanguageModel.mockResolvedValue({
      model: "platform-model",
      modelId: "gpt-mini",
      providerModelId: "gpt-5.4-mini",
      provider: "openai",
    })
    mocks.getCachedAIIntegration.mockResolvedValue({ id: "openai-int" })
    mocks.createAIModelInstance.mockReturnValue("openai-model")
    mocks.getOpenaiCompatibleAutoReplyIntegrationInDB.mockResolvedValue(null)
  })

  const summarize = () =>
    summarizeConversation({
      workspaceId: "ws-1",
      messages,
      preferredModels: [chain[1]],
    })
  function failure(statusCode: number, code?: string) {
    return new APICallError({
      message: "test",
      url: "",
      requestBodyValues: {},
      statusCode,
      data: { error: { code } },
    })
  }

  test.each([
    failure(429),
    failure(503),
    new DOMException("timeout", "TimeoutError"),
  ])("retries at most twice on transient faults", async (error) => {
    mocks.generateText.mockRejectedValue(error)
    await expect(summarize()).resolves.toMatchObject({
      success: false,
      reason: "providerError",
    })
    expect(mocks.generateText).toHaveBeenCalledTimes(3)
    expect(mocks.generateText).toHaveBeenCalledWith(
      expect.objectContaining({ maxRetries: 0 }),
    )
  })

  test.each([
    failure(429, "insufficient_quota"),
    failure(401),
  ])("does not retry billing or key errors", async (error) => {
    mocks.generateText.mockRejectedValue(error)
    await expect(summarize()).resolves.toMatchObject({ success: false })
    expect(mocks.generateText).toHaveBeenCalledOnce()
  })

  test.each([
    { text: "   " },
    { text: "cut", finishReason: "length" },
  ])("rejects incomplete results", async (response) => {
    mocks.generateText.mockResolvedValue(response)
    await expect(summarize()).resolves.toEqual({
      success: false,
      reason: "invalidSummary",
    })
  })

  test("rejects an oversized result even after shortening", async () => {
    mocks.generateText.mockResolvedValue({ text: "x".repeat(2001) })
    await expect(summarize()).resolves.toMatchObject({ success: false })
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
  })

  test("shrinks an over-limit batch, carrying forward the earlier summary", async () => {
    mocks.generateText
      .mockRejectedValueOnce(failure(400, "context_length_exceeded"))
      .mockResolvedValueOnce({ text: "prefix summary" })
      .mockResolvedValue({ text: "final" })
    const result = await summarizeConversation({
      workspaceId: "ws-1",
      messages: [{ role: "user", content: `first${"a".repeat(4000)}last` }],
      preferredModels: chain,
    })
    expect(result).toEqual({ success: true, summary: "final" })
    expect(mocks.generateText).toHaveBeenCalledTimes(3)
    expect(mocks.generateText.mock.calls[1][0].prompt).toContain("first")
    expect(mocks.generateText.mock.calls[2][0].prompt).toContain(
      "prefix summary",
    )
    expect(mocks.generateText.mock.calls[2][0].prompt).toContain("last")
  })

  test("keeps raw attachments out of prompts and refuses a partial multi-batch summary", async () => {
    mocks.generateText
      .mockResolvedValueOnce({ text: "prefix" })
      .mockResolvedValue({ text: "" })
    const result = await summarizeConversation({
      workspaceId: "ws-1",
      messages: [
        {
          role: "user",
          content: [
            { type: "file", data: "private-media", mediaType: "image/png" },
          ],
        },
        { role: "user", content: "đ".repeat(13_000) },
      ],
      preferredModels: chain,
    })
    expect(result).toEqual({ success: false, reason: "invalidSummary" })
    expect(mocks.generateText.mock.calls[0][0].prompt).not.toContain(
      "private-media",
    )
    expect(mocks.generateText.mock.calls[1][0].prompt).not.toContain("�")
  })

  test("summarizes 81 entries and the existing context with one short request", async () => {
    mocks.generateText.mockResolvedValue({ text: "updated" })
    const result = await summarizeConversation({
      workspaceId: "ws-1",
      existingSummary: "old context",
      messages: Array.from({ length: 81 }, (_, i) => ({
        role: "user",
        content: `item-${i}`,
      })),
      preferredModels: chain,
    })
    expect(result).toEqual({ success: true, summary: "updated" })
    expect(mocks.generateText).toHaveBeenCalledOnce()
    const prompt = mocks.generateText.mock.calls[0][0].prompt
    expect(prompt).toContain("old context")
    expect(prompt).toContain("item-0")
    expect(prompt).toContain("item-80")
    expect(prompt).toContain("2000 characters")
  })

  test("does not repeat a failed request when two platform aliases resolve to one model", async () => {
    mocks.createPlatformLanguageModel.mockResolvedValueOnce({
      model: "old-platform-model",
      modelId: "old",
      providerModelId: "gpt-5.4-mini",
      provider: "openai",
    })
    mocks.generateText
      .mockRejectedValueOnce(new AiPlatformError("creditsExhausted"))
      .mockResolvedValue({ text: "own summary" })
    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: [{ kind: "aiPlatform", model: "old" }, ...chain],
      }),
    ).resolves.toEqual({ success: true, summary: "own summary" })
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
    expect(mocks.generateText.mock.calls[1][0].model).toBe("openai-model")
  })

  test("summarizes on AI Platform (the charged model) when it comes first", async () => {
    mocks.generateText.mockResolvedValue({ text: " Summary " })

    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: chain,
      }),
    ).resolves.toEqual({ success: true, summary: "Summary" })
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
    ).resolves.toEqual({ success: true, summary: "From OpenAI" })
    expect(mocks.generateText).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "openai-model" }),
    )
  })

  test("backup credit waits for any connected own key, even one the agent does not name", async () => {
    mocks.getCachedAIIntegration.mockImplementation(
      async ({ provider }: { provider: string }) =>
        provider === "gemini" ? { id: "gemini-int" } : null,
    )
    mocks.generateText.mockResolvedValue({ text: "From Gemini" })
    mocks.findWorkspace.mockResolvedValue({ aiPlatformAutoReply: false })
    const backupChain = [chain[1], chain[0]]

    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: backupChain,
      }),
    ).resolves.toEqual({ success: true, summary: "From Gemini" })
    expect(mocks.createPlatformLanguageModel).not.toHaveBeenCalled()

    mocks.generateText
      .mockRejectedValueOnce(failure(401))
      .mockResolvedValue({ text: "From credit" })
    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: backupChain,
      }),
    ).resolves.toEqual({ success: true, summary: "From credit" })
    expect(mocks.generateText).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: "platform-model" }),
    )
  })

  test("backup credit waits for a connected own key when the chain names none", async () => {
    mocks.findWorkspace.mockResolvedValue({ aiPlatformAutoReply: false })
    mocks.generateText.mockResolvedValue({ text: "From own key" })

    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: [chain[0]],
      }),
    ).resolves.toEqual({ success: true, summary: "From own key" })
    expect(mocks.createPlatformLanguageModel).not.toHaveBeenCalled()
  })

  test("Auto Reply on: a chain naming no own key still runs credit first", async () => {
    mocks.generateText.mockResolvedValue({ text: "From credit" })

    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: [chain[0]],
      }),
    ).resolves.toEqual({ success: true, summary: "From credit" })
    expect(mocks.generateText).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ model: "platform-model" }),
    )
  })

  test("a failed own key goes straight to credit, not to another own key", async () => {
    mocks.findWorkspace.mockResolvedValue({ aiPlatformAutoReply: false })
    // Every provider is connected, so another own key could be picked.
    mocks.createAIModelInstance.mockImplementation(
      ({ provider, modelId }: { provider: string; modelId: string }) =>
        `${provider}:${modelId}`,
    )
    mocks.generateText
      .mockRejectedValueOnce(failure(401))
      .mockResolvedValue({ text: "From credit" })

    await expect(
      summarizeConversation({
        workspaceId: "ws-1",
        messages,
        preferredModels: [{ provider: "openai", model: "custom" }, chain[0]],
      }),
    ).resolves.toEqual({ success: true, summary: "From credit" })
    expect(
      mocks.generateText.mock.calls.map(([options]) => options.model),
    ).toEqual(["openai:custom", "platform-model"])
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
    ).resolves.toEqual({ success: true, summary: "From OpenAI" })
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
    ).resolves.toMatchObject({ success: false, reason: "unavailable" })
  })
})
