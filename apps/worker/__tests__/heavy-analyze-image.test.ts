import type { HeavyJobAnalyzeImage } from "@chatbotx.io/worker-config"
import { APICallError } from "ai"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  record: vi.fn(),
  createReplyModel: vi.fn(),
  generateText: vi.fn(),
  getObject: vi.fn(),
  headObject: vi.fn(),
}))

vi.mock("../src/heavy/handlers/provider-error", () => ({
  recordHeavyAIStepProviderError: mocks.record,
}))
vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: {
    getObject: mocks.getObject,
    headObject: mocks.headObject,
  },
}))
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()),
  generateText: mocks.generateText,
}))
vi.mock("../src/env", () => ({
  env: { HEAVY_MAX_IMAGE_BYTES: 1024 * 1024 },
}))
vi.mock("../src/lib/ai/reply-model", () => ({
  createReplyModel: mocks.createReplyModel,
  getProviderName: () => "openai",
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn() },
}))

const { analyzeImage } = await import("../src/heavy/handlers/analyze-image")

const jobData: HeavyJobAnalyzeImage["data"] = {
  mimeType: "image/jpeg",
  originPath: "workspace/image.jpg",
  prompt: "Describe the image",
  providerInfo: { model: "gpt-vision", provider: "openai" },
  sizeBytes: 3,
  workspaceId: "workspace-1",
}

describe("analyzeImage", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.headObject.mockResolvedValue({ ContentLength: 3 })
    mocks.getObject.mockResolvedValue(new Uint8Array([1, 2, 3]))
    mocks.createReplyModel.mockResolvedValue({ model: "vision-model" })
    mocks.generateText.mockResolvedValue({ text: "  A photo  " })
  })

  test.each([
    [401, "invalid_api_key"],
    [429, "insufficient_quota"],
  ] as const)("falls back on provider account error %i", async (statusCode, code) => {
    mocks.generateText.mockRejectedValueOnce(
      new APICallError({
        statusCode,
        url: "https://example.invalid",
        requestBodyValues: {},
        message: "sensitive provider detail",
        responseBody: JSON.stringify({ error: { code } }),
      }),
    )
    await expect(analyzeImage(jobData)).resolves.toEqual({ analysis: "" })
    expect(mocks.record).toHaveBeenCalledWith({
      workspaceId: jobData.workspaceId,
      provider: "openai",
      error: expect.any(Error),
    })
    expect(mocks.record.mock.calls[0]?.[0].error.message).not.toContain(
      "sensitive",
    )
  })

  test("propagates a technical failure for retry", async () => {
    mocks.generateText.mockRejectedValueOnce(new Error("timeout"))
    await expect(analyzeImage(jobData)).rejects.toThrow("timeout")
  })

  test("sends the image as a file part with its exact MIME type", async () => {
    await expect(analyzeImage(jobData)).resolves.toEqual({
      analysis: "A photo",
    })

    expect(mocks.generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRetries: 0,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Describe the image" },
              {
                data: new Uint8Array([1, 2, 3]),
                mediaType: "image/jpeg",
                type: "file",
              },
            ],
          },
        ],
      }),
    )
  })
})
