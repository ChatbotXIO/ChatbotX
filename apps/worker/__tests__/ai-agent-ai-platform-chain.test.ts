/**
 * Phase 5: an AI Agent's model chain can hold an AI Platform entry. The
 * shared reply model builds it through the platform factory (credit check
 * and charge), treats a refusal as "not usable" so callers go on to the next
 * entry, and the heavy image reader reads images with it (no retry on a
 * refusal). Stream refusals are written once to the Error Log.
 */

import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { heavyJobDataSchema } from "@chatbotx.io/worker-config"
import { UnrecoverableError } from "bullmq"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  createPlatformLanguageModel: vi.fn(),
  getAIIntegrationInDB: vi.fn(),
  createAIProviderInstance: vi.fn(),
  logProviderError: vi.fn(async () => undefined),
  generateText: vi.fn(),
  getObject: vi.fn(),
  headObject: vi.fn(),
}))

vi.mock("@chatbotx.io/ai/platform", () => ({
  createPlatformLanguageModel: mocks.createPlatformLanguageModel,
}))
vi.mock("@chatbotx.io/ai/server", () => ({
  createAIProviderInstance: mocks.createAIProviderInstance,
  createOpenaiCompatibleModelInstance: vi.fn(),
  getAIIntegrationInDB: mocks.getAIIntegrationInDB,
}))
vi.mock("@chatbotx.io/ai", () => ({ aiTimeouts: { aiStep: 30_000 } }))
vi.mock("@chatbotx.io/business", () => ({
  integrationOpenaiCompatibleService: { findByWorkspaceIdAndId: vi.fn() },
}))
vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: mocks.logProviderError,
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: { getObject: mocks.getObject, headObject: mocks.headObject },
}))
vi.mock("ai", () => ({ generateText: mocks.generateText }))
vi.mock("../src/env", () => ({ env: { HEAVY_MAX_IMAGE_BYTES: 1024 } }))
vi.mock("../src/lib/logger", () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { createReplyModel, getProviderName } = await import(
  "../src/lib/ai/reply-model"
)
const { analyzeImage } = await import("../src/heavy/handlers/analyze-image")
const { aiPlatformStreamOnError } = await import(
  "../src/integration/handlers/shared/ai-platform-refusal"
)

const platformEntry = { kind: "aiPlatform" as const, model: "" }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.createPlatformLanguageModel.mockResolvedValue({
    model: { type: "platform-model" },
    modelId: "gpt-mini",
    provider: "openai",
  })
  mocks.headObject.mockResolvedValue({ ContentLength: 3 })
  mocks.getObject.mockResolvedValue(new Uint8Array([1, 2, 3]))
  mocks.generateText.mockResolvedValue({ text: " A cat " })
})

describe("createReplyModel with an AI Platform entry", () => {
  test("builds the model through the platform factory, never an integration", async () => {
    await expect(
      createReplyModel({ providerInfo: platformEntry, workspaceId: "ws-1" }),
    ).resolves.toEqual({ model: { type: "platform-model" } })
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

  test("cannot read images (DeepSeek): fails for good", async () => {
    mocks.createPlatformLanguageModel.mockRejectedValue(
      new AiPlatformError("capabilityUnavailable"),
    )
    await expect(analyzeImage(data)).rejects.toBeInstanceOf(UnrecoverableError)
  })

  test("no credits during the call: fails for good, no retry", async () => {
    mocks.generateText.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )
    await expect(analyzeImage(data)).rejects.toBeInstanceOf(UnrecoverableError)
  })
})

describe("aiPlatformStreamOnError", () => {
  const context = {
    conversation: { id: "c-1", workspaceId: "ws-1", contactId: "ct-1" },
    contactInbox: { sourceId: "src-1" },
    provider: "aiPlatform",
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

  test("other stream errors are only logged", async () => {
    await aiPlatformStreamOnError(context)({ error: new Error("boom") })
    expect(mocks.logProviderError).not.toHaveBeenCalled()
  })
})
