/**
 * Phase 5: an AI Agent's model chain can hold an AI Platform entry. The
 * shared reply model builds it through the platform factory (credit check
 * and charge), treats a refusal as "not usable" so callers go on to the next
 * entry, and the heavy image reader reads images with it (no retry on a
 * refusal). Stream refusals are written once to the Error Log. With backup
 * credit on, a reply runs the own key first and AI credit when it fails.
 */

import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import {
  heavyAnalyzeImageResultSchema,
  heavyJobDataSchema,
} from "@chatbotx.io/worker-config"
import { APICallError, RetryError, tool } from "ai"
import { MockLanguageModelV4, simulateReadableStream } from "ai/test"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { z } from "zod"
import type { ReplyByAIProps } from "../src/integration/handlers/automated-response/replies"
import { logger } from "../src/lib/logger"

const mocks = vi.hoisted(() => ({
  createPlatformLanguageModel: vi.fn(),
  getAIIntegrationInDB: vi.fn(),
  createAIProviderInstance: vi.fn(),
  logProviderError: vi.fn(async () => undefined),
  generateText: vi.fn(),
  getObject: vi.fn(),
  headObject: vi.fn(),
  findWorkspace: vi.fn(),
  getAIToolset: vi.fn(),
  sendMessageAndWait: vi.fn(),
  triggerDefaultReplyFlow: vi.fn(),
}))

vi.mock("@chatbotx.io/ai/platform", () => ({
  createPlatformLanguageModel: mocks.createPlatformLanguageModel,
}))
vi.mock("@chatbotx.io/ai/server", () => ({
  aiContextService: { appendHistory: vi.fn() },
  appendAIAgentActionToolProtocol: (prompt: string) => prompt,
  appendCustomerInputGuard: (prompt: string) => prompt,
  appendFabricationGuard: (prompt: string) => prompt,
  appendHandoffPolicy: (prompt: string) => prompt,
  appendKnowledgeBaseGuard: (prompt: string) => prompt,
  appendToolOutputGuard: (prompt: string) => prompt,
  getAIToolset: mocks.getAIToolset,
  McpClient: vi.fn(),
  normalizeAuthorizedWebSearchDomains: vi.fn(),
  normalizeMcpContent: vi.fn(),
  createAIProviderInstance: mocks.createAIProviderInstance,
  createOpenaiCompatibleModelInstance: vi.fn(),
  getAIIntegrationInDB: mocks.getAIIntegrationInDB,
}))

vi.mock("@chatbotx.io/business", () => ({
  workspaceService: { findById: mocks.findWorkspace },
  integrationOpenaiCompatibleService: { findByWorkspaceIdAndId: vi.fn() },
}))
vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: mocks.logProviderError,
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: { getObject: mocks.getObject, headObject: mocks.headObject },
}))
vi.mock("@chatbotx.io/business/ai-platform/runtime", () => ({
  recordPlatformBusinessOutcome: vi.fn(),
}))
vi.mock("@chatbotx.io/variables", () => ({
  contactVariableService: { getAll: vi.fn(async () => []) },
}))
vi.mock("../src/integration/utils/message", () => ({
  sendMessageAndWait: mocks.sendMessageAndWait,
  sendMessageWithRender: vi.fn(),
}))
vi.mock("../src/integration/handlers/automated-response/ad-context", () => ({
  resolveAdContextPrompt: vi.fn(async () => null),
}))
vi.mock("../src/integration/handlers/automated-response/default-reply", () => ({
  triggerDefaultReplyFlow: mocks.triggerDefaultReplyFlow,
}))
vi.mock("../src/integration/handlers/automated-response/rich-reply", () => ({
  handleRichAIReply: vi.fn(),
}))
vi.mock(
  "../src/integration/handlers/automated-response/system-tools/document-reader",
  () => ({ createDocumentReaderExecutor: vi.fn() }),
)
vi.mock(
  "../src/integration/handlers/automated-response/system-tools/image-reader",
  () => ({ createImageReaderExecutor: vi.fn() }),
)
vi.mock(
  "../src/integration/handlers/automated-response/system-tools/url-reader",
  () => ({ createUrlReaderExecutor: vi.fn() }),
)
vi.mock("../src/integration/handlers/ai-agent-actions/tool-executor", () => ({
  createAIAgentActionsTool: vi.fn(),
  resolveActionValueFieldNames: vi.fn(),
}))
vi.mock("../src/trigger/services/handoff-executor.service", () => ({
  handoffExecutorService: { execute: vi.fn() },
}))
vi.mock("ai", async (load) => ({
  ...(await load<typeof import("ai")>()),
  generateText: mocks.generateText,
}))
vi.mock("../src/env", () => ({ env: { HEAVY_MAX_IMAGE_BYTES: 1024 } }))
vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { createReplyModel, getProviderName } = await import(
  "../src/lib/ai/reply-model"
)
const { analyzeImage } = await import("../src/heavy/handlers/analyze-image")
const { aiPlatformStreamOnError } = await import(
  "../src/integration/handlers/shared/ai-platform-refusal"
)

const { orderAutoReplyModels } = await import("../src/lib/ai/auto-reply-models")
const { replyByAI } = await import(
  "../src/integration/handlers/automated-response/replies"
)
const platformEntry = { kind: "aiPlatform" as const, model: "" }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.createPlatformLanguageModel.mockResolvedValue({
    model: { type: "platform-model" },
    modelId: "gpt-mini",
    provider: "openai",
  })
  mocks.findWorkspace.mockResolvedValue({
    aiPlatformEnabled: true,
    aiPlatformAutoReply: true,
    aiPlatformFallback: true,
  })
  mocks.getAIToolset.mockResolvedValue({ tools: {}, cleanup: vi.fn() })
  mocks.headObject.mockResolvedValue({ ContentLength: 3 })
  mocks.getObject.mockResolvedValue(new Uint8Array([1, 2, 3]))
  mocks.generateText.mockResolvedValue({ text: " A cat " })
})

describe("workspace AI Auto Reply", () => {
  const own = { provider: "openai" as const, model: "byok" }
  const first = { kind: "aiPlatform" as const, model: "first" }
  const second = { kind: "aiPlatform" as const, model: "second" }
  const enabled = {
    aiPlatformEnabled: true,
    aiPlatformAutoReply: true,
    aiPlatformFallback: false,
  }

  test.each([
    [false, false],
    [true, false],
    [false, true],
  ])("skips managed models with enabled=%s and autoReply=%s", (aiPlatformEnabled, aiPlatformAutoReply) => {
    expect(
      orderAutoReplyModels([first, own], {
        aiPlatformEnabled,
        aiPlatformAutoReply,
        aiPlatformFallback: false,
      }),
    ).toEqual([own])
  })

  test("prefers all explicit platform entries in order without rewriting the agent", () => {
    const models = [own, first, second]
    expect(orderAutoReplyModels(models, enabled)).toEqual([first, second, own])
    expect(models).toEqual([own, first, second])
  })

  test("selects the current default exactly once for old agents", () => {
    const ordered = orderAutoReplyModels([own], enabled)
    expect(ordered).toEqual([platformEntry, own])
    expect(orderAutoReplyModels(ordered, enabled)).toEqual(ordered)
    expect(orderAutoReplyModels([], enabled)).toEqual([platformEntry])
  })
})

describe("createReplyModel with an AI Platform entry", () => {
  test("builds the model through the platform factory, never an integration", async () => {
    await expect(
      createReplyModel({ providerInfo: platformEntry, workspaceId: "ws-1" }),
    ).resolves.toEqual({
      model: { type: "platform-model" },
      modelId: "gpt-mini",
    })
    expect(mocks.createPlatformLanguageModel).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      step: { stepType: "aiGenerateTextAgent" },
      modelId: "",
    })
    expect(mocks.getAIIntegrationInDB).not.toHaveBeenCalled()
    expect(getProviderName(platformEntry)).toBe("aiPlatform")
  })

  test("a refusal (turned off, not configured) is 'not usable': null", async () => {
    mocks.createPlatformLanguageModel.mockRejectedValue(
      new AiPlatformError("workspaceDisabled"),
    )
    await expect(
      createReplyModel({ providerInfo: platformEntry, workspaceId: "ws-1" }),
    ).resolves.toBeNull()
  })

  test("any other failure still throws", async () => {
    mocks.createPlatformLanguageModel.mockRejectedValue(new Error("db down"))
    await expect(
      createReplyModel({ providerInfo: platformEntry, workspaceId: "ws-1" }),
    ).rejects.toThrow("db down")
  })
})

describe("heavy analyzeImage with an AI Platform entry", () => {
  const data = {
    mimeType: "image/jpeg",
    originPath: "ws-1/image.jpg",
    prompt: "Describe",
    providerInfo: platformEntry,
    sizeBytes: 3,
    workspaceId: "ws-1",
  }

  test("the queue schema accepts it", () => {
    expect(
      heavyJobDataSchema.safeParse({ type: "analyzeImage", data }).success,
    ).toBe(true)
  })

  test("reads the image with a model that can read images", async () => {
    await expect(analyzeImage(data)).resolves.toEqual({ analysis: "A cat" })
    expect(mocks.createPlatformLanguageModel).toHaveBeenCalledWith(
      expect.objectContaining({ step: { stepType: "aiAnalyzeImage" } }),
    )
  })

  test("falls back when the model cannot read images", async () => {
    mocks.createPlatformLanguageModel.mockRejectedValue(
      new AiPlatformError("capabilityUnavailable"),
    )
    expect(
      heavyAnalyzeImageResultSchema.parse(await analyzeImage(data)),
    ).toEqual({ analysis: "" })
    expect(mocks.logProviderError).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", provider: "ai-platform" }),
    )
  })

  test("logs exhausted credits in the workspace and returns a valid fallback", async () => {
    mocks.generateText.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )
    expect(
      heavyAnalyzeImageResultSchema.parse(await analyzeImage(data)),
    ).toEqual({ analysis: "" })
    expect(mocks.logProviderError).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "ws-1", provider: "ai-platform" }),
    )
  })
})

describe("aiPlatformStreamOnError", () => {
  const context = {
    conversation: { id: "c-1", workspaceId: "ws-1", contactId: "ct-1" },
    contactInbox: { sourceId: "src-1" },
    provider: "aiPlatform" as const,
    modelId: "",
  }

  test("writes an AI Platform refusal to the Error Log once per stream", async () => {
    const onError = aiPlatformStreamOnError(context)
    await onError({ error: new AiPlatformError("creditsExhausted") })
    await onError({ error: new AiPlatformError("creditsExhausted") })
    expect(mocks.logProviderError).toHaveBeenCalledTimes(1)
    expect(mocks.logProviderError).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "ai-platform",
        workspaceId: "ws-1",
        contactId: "ct-1",
        sourceId: "src-1",
      }),
    )
  })

  test.each([
    401, 429, 503,
  ])("never logs the SDK request or response for HTTP %i", async (statusCode) => {
    const api = new APICallError({
      message: "private message",
      url: "https://example.org/?key=private",
      requestBodyValues: { input: "private chat" },
      statusCode,
      responseBody: JSON.stringify({
        error: { code: "insufficient_quota", message: "private body" },
      }),
    })
    const error =
      statusCode === 401
        ? api
        : new RetryError({
            message: "private retry",
            reason: "maxRetriesExceeded",
            errors: [api],
          })
    const report = aiPlatformStreamOnError({
      ...context,
      provider: "openaiCompatible",
    })
    await report({ error })
    await report({ error })
    if (statusCode === 503) {
      expect(logger.error).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ statusCode }),
        expect.any(String),
      )
      expect(mocks.logProviderError).not.toHaveBeenCalled()
    } else {
      expect(logger.error).not.toHaveBeenCalled()
      expect(mocks.logProviderError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          provider: "openai-compatible",
          httpCode: String(statusCode),
          error: expect.any(String),
        }),
      )
    }
    expect(
      JSON.stringify([
        vi.mocked(logger.error).mock.calls,
        vi.mocked(logger.warn).mock.calls,
        mocks.logProviderError.mock.calls,
      ]),
    ).not.toContain("private")
  })

  test("other stream errors are only logged", async () => {
    await aiPlatformStreamOnError(context)({ error: new Error("boom") })
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })
})

describe("replies with backup credit", () => {
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  }
  const answering = (text: string) =>
    new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "1" },
            { type: "text-delta", id: "1", delta: text },
            { type: "text-end", id: "1" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage,
            },
          ],
        }),
      }),
    })
  const rejectedKey = new APICallError({
    message: "bad key",
    url: "https://example.org",
    requestBodyValues: {},
    statusCode: 401,
  })
  const failing = () =>
    new MockLanguageModelV4({ doStream: () => Promise.reject(rejectedKey) })

  const reply = () =>
    replyByAI({
      conversation: { id: "c-1", workspaceId: "ws-1", contactId: "ct-1" },
      contactInbox: { id: "ci-1", sourceId: "src-1", inboxId: "i-1" },
      messages: [{ role: "user", content: "Hello" }],
      aiAgent: {
        id: "a-1",
        workspaceId: "ws-1",
        models: [{ provider: "openai", model: "own" }],
        tools: [],
      },
      fileOnlyTrigger: false,
      defaultReplyFrequency: "allTime",
    } as unknown as ReplyByAIProps)

  const useModels = (own: MockLanguageModelV4, credit: MockLanguageModelV4) => {
    mocks.getAIIntegrationInDB.mockResolvedValue({ id: "own-key" })
    mocks.createAIProviderInstance.mockReturnValue(() => own)
    mocks.createPlatformLanguageModel.mockResolvedValue({
      model: credit,
      modelId: "gpt-mini",
      provider: "openai",
    })
  }
  const backup = (aiPlatformFallback: boolean) =>
    mocks.findWorkspace.mockResolvedValue({
      aiPlatformEnabled: true,
      aiPlatformAutoReply: false,
      aiPlatformFallback,
    })

  test("a failing own key is answered on credit, and the next message tries the own key first", async () => {
    backup(true)
    const credit = answering("From credit")
    const broken = failing()
    useModels(broken, credit)

    await expect(reply()).resolves.toMatchObject({ provider: "aiPlatform" })
    expect(broken.doStreamCalls).toHaveLength(1)
    expect(credit.doStreamCalls).toHaveLength(1)
    expect(mocks.sendMessageAndWait).toHaveBeenCalledExactlyOnceWith(
      "c-1",
      "From credit",
      undefined,
    )

    const repaired = answering("From own key")
    useModels(repaired, credit)
    await expect(reply()).resolves.toMatchObject({ provider: "openai" })
    expect(repaired.doStreamCalls).toHaveLength(1)
    expect(credit.doStreamCalls).toHaveLength(1)
  })

  test("a missing own key is answered on credit", async () => {
    backup(true)
    const own = answering("unused")
    useModels(own, answering("From credit"))
    mocks.getAIIntegrationInDB.mockResolvedValue(null)

    await expect(reply()).resolves.toMatchObject({ provider: "aiPlatform" })
    expect(own.doStreamCalls).toHaveLength(0)
  })

  test("backup off: a failing own key spends no credit", async () => {
    backup(false)
    const credit = answering("From credit")
    useModels(failing(), credit)

    await expect(reply()).resolves.toBeNull()
    expect(mocks.createPlatformLanguageModel).not.toHaveBeenCalled()
    expect(credit.doStreamCalls).toHaveLength(0)
  })

  test("an own key failing after a tool ran is not retried on credit", async () => {
    backup(true)
    const execute = vi.fn(async () => "booked")
    mocks.getAIToolset.mockResolvedValue({
      tools: { book: tool({ inputSchema: z.object({}), execute }) },
      cleanup: vi.fn(),
    })
    mocks.triggerDefaultReplyFlow.mockResolvedValue("triggered")
    let step = 0
    const own = new MockLanguageModelV4({
      doStream: () => {
        step += 1
        if (step > 1) {
          return Promise.reject(rejectedKey)
        }
        return Promise.resolve({
          stream: simulateReadableStream({
            chunks: [
              {
                type: "tool-call",
                toolCallId: "t-1",
                toolName: "book",
                input: "{}",
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage,
              },
            ],
          }),
        })
      },
    })
    const credit = answering("From credit")
    useModels(own, credit)

    await expect(reply()).resolves.toMatchObject({
      provider: "openai",
      usedFallbackText: true,
    })
    expect(own.doStreamCalls).toHaveLength(2)
    expect(execute).toHaveBeenCalledOnce()
    expect(credit.doStreamCalls).toHaveLength(0)
  })
})
