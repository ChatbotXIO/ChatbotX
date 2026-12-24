import sharp from "sharp"
import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => {
  class TranslationIntegrationUnavailableError extends Error {}
  class PostStudioOutputError extends Error {}
  class PostAiProviderFailure extends Error {
    code: string
    constructor(code: string) {
      super(code)
      this.code = code
    }
  }
  class PostWriterProviderError extends Error {
    code: string
    constructor(code: string) {
      super(code)
      this.code = code
    }
  }
  return {
    PostWriterProviderError,
    PostAiProviderFailure,
    PostStudioOutputError,
    TranslationIntegrationUnavailableError,
    runGuardedAiCall: vi.fn(),
    findIntegration: vi.fn(),
    generateAiImage: vi.fn(),
    platform: vi.fn(),
    resolveImageModel: vi.fn(),
    resolveModel: vi.fn(),
    resolveTranslationModel: vi.fn(),
    studioProfileOf: vi.fn(),
    writeImagePrompt: vi.fn(),
  }
})

vi.mock("@chatbotx.io/ai", () => ({
  aiProviders: { enum: { gemini: "gemini", openai: "openai" } },
  aiTimeouts: { aiTotal: 60_000 },
  contentRejectionOf: (error: { rejection?: object }) =>
    error.rejection ?? null,
  modelFailureFacts: (error: { facts?: object }) => error.facts ?? {},
}))
vi.mock("@chatbotx.io/ai/platform", () => ({
  createPlatformImageModel: state.platform,
}))
vi.mock("@chatbotx.io/ai/server", () => ({
  aiIntegrationService: { findBy: state.findIntegration },
}))
vi.mock("@chatbotx.io/ai/post-studio", () => ({
  asProviderFailure: async (call: () => Promise<unknown>) => {
    try {
      return await call()
    } catch (error) {
      throw error instanceof state.PostStudioOutputError
        ? new state.PostAiProviderFailure("emptyOutput")
        : error
    }
  },
  PostStudioOutputError: state.PostStudioOutputError,
  styleDirectionOf: (style: string) => `Look: ${style}.`,
  reportingPaidCalls: (model: unknown) => model,
  writeImagePrompt: state.writeImagePrompt,
}))
vi.mock("@chatbotx.io/ai/post-writer", () => ({
  PostWriterProviderError: state.PostWriterProviderError,
  toProviderFailure: (error: Error) =>
    error.message === "slow" ? "timeout" : "providerError",
}))
vi.mock("@chatbotx.io/ai/translation", () => ({
  TranslationIntegrationUnavailableError:
    state.TranslationIntegrationUnavailableError,
  resolveTranslationModel: state.resolveTranslationModel,
}))
vi.mock("@chatbotx.io/business", () => ({
  AI_DAILY_LIMIT_CODE: "aiDailyLimitReached",
  AI_NOT_CONNECTED_CODE: "aiNotConnected",
  AI_RATE_LIMITED_CODE: "aiRateLimited",
  AI_REQUEST_IN_PROGRESS_CODE: "aiRequestInProgress",
  EMPTY_PAGE_PROFILE_DATA: { empty: true },
  PostAiProviderFailure: state.PostAiProviderFailure,
  runGuardedAiCall: state.runGuardedAiCall,
  resolvePostAiImageModel: state.resolveImageModel,
  studioProfileOf: state.studioProfileOf,
  resolvePostAiModel: state.resolveModel,
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class extends Error {
    code: string
    constructor(message: string, code: string) {
      super(message)
      this.code = code
    }
  },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))
vi.mock("../src/shared/ai-image", () => ({
  generateAiImage: state.generateAiImage,
}))

const { drawPostImage } = await import("../src/post-studio/draw-post-image")
const { logger } = await import("../src/lib/logger")
const { ChatbotXException } = await import("@chatbotx.io/business/errors")

const LINK_TAG_OR_GAP = /https|#coffee|\[GIÁ\]/
const DATED = /Today is \d{4}-\d{2}-\d{2}/
const IMAGE_PROMPT_KEY = /^imagePrompt:ws-1:[0-9a-f]{64}$/
const base = {
  aspect: "4:5" as const,
  signal: new AbortController().signal,
  text: "Salted coffee is here",
  workspaceId: "ws-1",
}

beforeEach(() => {
  vi.resetAllMocks()
  state.resolveImageModel.mockResolvedValue({
    integrationId: "openai",
    modelId: "gpt-image-2",
    provider: "openai",
  })
  state.findIntegration.mockResolvedValue({ id: "integration" })
  // The guard itself has its own tests: here it runs `prepare`, then `produce`.
  state.runGuardedAiCall.mockImplementation(
    async (run: {
      prepare: (context: { paid: () => void }) => Promise<unknown>
      produce: (prepared: unknown, signal: AbortSignal) => Promise<unknown>
    }) =>
      await run.produce(
        await run.prepare({ paid: vi.fn() }),
        new AbortController().signal,
      ),
  )
  state.resolveModel.mockResolvedValue({})
  state.resolveTranslationModel.mockResolvedValue({ model: "text-model" })
  state.writeImagePrompt.mockResolvedValue({ altText: "a", prompt: "written" })
  state.generateAiImage.mockImplementation(openAiPortrait)
  state.studioProfileOf.mockResolvedValue({ sells: "coffee" })
})

/** What OpenAI answers for the 2:3 size we ask for. */
const openAiPortrait = async () => ({
  buffer: await sharp({
    create: {
      background: { b: 40, g: 80, r: 200 },
      channels: 3,
      height: 1536,
      width: 1024,
    },
  })
    .jpeg()
    .toBuffer(),
  contentType: "image/jpeg",
})
const sizeOf = async (bytes: Buffer) => {
  const { height, width } = await sharp(bytes).metadata()
  return { height, width }
}

describe("drawPostImage", () => {
  test("a Gemini Platform post uses the selected alias and aspect ratio without a BYOK lookup", async () => {
    state.resolveImageModel.mockResolvedValue({
      provider: "aiPlatform",
      modelId: "poster",
    })
    state.platform.mockResolvedValue({
      model: "wrapped-gemini",
      provider: "gemini",
      modelId: "poster",
    })
    await drawPostImage({ ...base, prompt: "Coffee" })
    expect(state.platform).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: "poster" }),
    )
    expect(state.generateAiImage).toHaveBeenCalledTimes(1)
    expect(state.generateAiImage.mock.calls[0][0]).toMatchObject({
      model: "wrapped-gemini",
      aspectRatio: "4:5",
    })
    expect(state.generateAiImage.mock.calls[0][0].size).toBeUndefined()
    expect(state.findIntegration).not.toHaveBeenCalled()
  })

  test("a Platform image uses the billed model and its actual provider shape", async () => {
    state.resolveImageModel.mockResolvedValue({
      provider: "aiPlatform",
      modelId: "poster",
    })
    state.platform.mockResolvedValue({
      model: "billed",
      modelId: "poster",
      provider: "openai",
    })
    const result = await drawPostImage({ ...base, prompt: "Coffee" })
    expect(result).toMatchObject({ mimeType: "image/jpeg" })
    expect(state.generateAiImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "billed",
        prompt: "Coffee",
        size: "1024x1536",
      }),
    )
    expect(state.writeImagePrompt).not.toHaveBeenCalled()
    expect(state.findIntegration).not.toHaveBeenCalled()
  })

  test("no image AI resolves: imageModelUnavailable, nothing is called", async () => {
    state.resolveImageModel.mockResolvedValue(null)

    await expect(drawPostImage(base)).resolves.toEqual({
      errorCode: "imageModelUnavailable",
    })
    expect(state.generateAiImage).not.toHaveBeenCalled()
  })

  test("a provider with no connected integration is imageModelUnavailable too", async () => {
    state.findIntegration.mockResolvedValue(null)

    await expect(drawPostImage(base)).resolves.toEqual({
      errorCode: "imageModelUnavailable",
    })
  })

  test("draws from a prompt written out of the post text, with the model's size hint", async () => {
    const drawn = await drawPostImage(base)

    expect(drawn).toMatchObject({ mimeType: "image/jpeg" })
    expect(state.writeImagePrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        aspect: "4:5",
        postText: "Salted coffee is here",
      }),
    )
    expect(state.generateAiImage).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: "gpt-image-2",
        prompt: "written",
        provider: "openai",
        size: "1024x1536",
      }),
    )
  })

  test.each([
    ["4:5", { height: 1280, width: 1024 }],
    ["9:16", { height: 1536, width: 864 }],
  ] as const)("a %s request on the 1024x1536 answer is cut to the exact shape", async (aspect, expected) => {
    const drawn = await drawPostImage({ ...base, aspect })

    if ("errorCode" in drawn) {
      throw new Error("expected an image")
    }
    expect(await sizeOf(drawn.bytes)).toEqual(expected)
  })

  describe("a PNG answer (OpenAI's default) becomes what Instagram accepts", () => {
    const png = async (height: number, alpha: boolean) => ({
      buffer: await sharp({
        create: {
          background: { alpha: alpha ? 0.3 : 1, b: 40, g: 80, r: 200 },
          channels: 4,
          height,
          width: 1024,
        },
      })
        .png()
        .toBuffer(),
      contentType: "image/png",
    })

    test.each([
      ["4:5", 1536, { height: 1280, width: 1024 }],
      ["1:1", 1024, { height: 1024, width: 1024 }],
    ] as const)("an %s PNG is returned as JPEG of the right size", async (aspect, height, expected) => {
      state.generateAiImage.mockResolvedValue(await png(height, false))

      const drawn = await drawPostImage({ ...base, aspect })

      if ("errorCode" in drawn) {
        throw new Error("expected an image")
      }
      expect(drawn.mimeType).toBe("image/jpeg")
      expect((await sharp(drawn.bytes).metadata()).format).toBe("jpeg")
      expect(await sizeOf(drawn.bytes)).toEqual(expected)
    })

    test.each([
      ["4:5", 1536],
      ["1:1", 1024],
    ] as const)("a %s PNG with transparency is flattened onto white and returned as JPEG", async (aspect, height) => {
      state.generateAiImage.mockResolvedValue(await png(height, true))

      const drawn = await drawPostImage({ ...base, aspect })

      if ("errorCode" in drawn) {
        throw new Error("expected an image")
      }
      expect(drawn.mimeType).toBe("image/jpeg")
      expect((await sharp(drawn.bytes).metadata()).hasAlpha).toBe(false)
    })
  })

  test("Gemini gets an aspect ratio, not a size, and its answer is not cut", async () => {
    state.resolveImageModel.mockResolvedValue({
      integrationId: "gemini",
      modelId: "g",
      provider: "gemini",
    })

    await drawPostImage(base)

    const call = state.generateAiImage.mock.calls[0][0]
    expect(call.aspectRatio).toBe("4:5")
    expect(call.size).toBeUndefined()
    expect(state.generateAiImage).toHaveBeenCalledTimes(1)
  })

  test("a prompt that was sent is used as it is, with no writing call", async () => {
    await drawPostImage({ ...base, prompt: "  a red cup " })

    expect(state.writeImagePrompt).not.toHaveBeenCalled()
    expect(state.generateAiImage).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "a red cup" }),
    )
  })

  test("no writing AI: the post text stands in, inside a no-text, no-logo instruction", async () => {
    state.resolveTranslationModel.mockRejectedValue(
      new state.TranslationIntegrationUnavailableError(),
    )

    await drawPostImage(base)

    const { prompt } = state.generateAiImage.mock.calls[0][0]
    expect(prompt).toContain("Salted coffee is here")
    expect(prompt).toContain("No text")
    expect(prompt).toContain("no logo")
  })

  test("the fallback keeps the style and hints, and drops links, hashtags and gaps from the subject", async () => {
    state.resolveTranslationModel.mockRejectedValue(
      new state.TranslationIntegrationUnavailableError(),
    )

    await drawPostImage({
      ...base,
      direction: "wooden table",
      style: "seasonal",
      text: "Cà phê muối giá [GIÁ] https://x.test/a #coffee",
    })

    const { prompt } = state.generateAiImage.mock.calls[0][0]
    expect(prompt).toContain("Cà phê muối giá")
    expect(prompt).not.toMatch(LINK_TAG_OR_GAP)
    expect(prompt).toContain("Look: seasonal.")
    expect(prompt).toMatch(DATED)
    expect(prompt).toContain("wooden table")
  })

  test("the prompt writer is told today's date for a seasonal look", async () => {
    await drawPostImage({ ...base, style: "seasonal" })

    expect(state.writeImagePrompt.mock.calls[0][0].now).toBeInstanceOf(Date)
  })

  test("a writing AI that answers nothing usable falls back to the post text too", async () => {
    state.writeImagePrompt.mockRejectedValue(new state.PostStudioOutputError())

    await drawPostImage(base)

    expect(state.generateAiImage.mock.calls[0][0].prompt).toContain(
      "Salted coffee is here",
    )
  })

  test("the prompt is written through the Posts AI guard, tied to the job's signal", async () => {
    await drawPostImage(base)

    expect(state.runGuardedAiCall).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: expect.stringMatching(IMAGE_PROMPT_KEY),
        requestSignal: expect.any(AbortSignal),
        workspaceId: "ws-1",
      }),
    )
  })

  test.each([
    ["the day's limit", "aiDailyLimitReached"],
    ["the per-minute limit", "aiRateLimited"],
    ["another call in flight", "aiRequestInProgress"],
  ])("%s of the guard on the prompt writer draws from the post text instead of failing", async (_name, code) => {
    state.runGuardedAiCall.mockRejectedValue(new ChatbotXException("x", code))

    const drawn = await drawPostImage(base)

    expect(drawn).toMatchObject({ mimeType: "image/jpeg" })
    expect(state.writeImagePrompt).not.toHaveBeenCalled()
    expect(state.generateAiImage).toHaveBeenCalledTimes(1)
    expect(state.generateAiImage.mock.calls[0][0].prompt).toContain(
      "Salted coffee is here",
    )
  })

  test("the page profile of the destination reaches the prompt writer; none means an empty profile", async () => {
    await drawPostImage({ ...base, publishDestinationId: "d1" })
    await drawPostImage(base)

    expect(state.studioProfileOf).toHaveBeenCalledTimes(1)
    expect(state.studioProfileOf).toHaveBeenCalledWith({
      publishDestinationId: "d1",
      workspaceId: "ws-1",
    })
    expect(state.writeImagePrompt.mock.calls[0][0].profile).toEqual({
      sells: "coffee",
    })
    expect(state.writeImagePrompt.mock.calls[1][0].profile).toEqual({
      empty: true,
    })
  })

  test("a rate limit from the prompt writer keeps its own code", async () => {
    state.writeImagePrompt.mockRejectedValue(
      new state.PostWriterProviderError("rateLimited"),
    )

    await expect(drawPostImage(base)).resolves.toEqual({
      errorCode: "rateLimited",
    })
    expect(state.generateAiImage).not.toHaveBeenCalled()
  })

  test("a provider failure is an error code for the job, not a throw", async () => {
    state.generateAiImage.mockRejectedValue(new Error("slow"))

    await expect(drawPostImage(base)).resolves.toEqual({ errorCode: "timeout" })
  })

  test("the failure is logged with the provider's status and code, and nothing else of the answer", async () => {
    state.generateAiImage.mockRejectedValue(
      Object.assign(new Error("denied"), {
        facts: { providerCode: "model_not_found", statusCode: 404 },
      }),
    )

    await drawPostImage(base)

    expect(vi.mocked(logger.warn).mock.calls[0]?.[0]).toMatchObject({
      providerCode: "model_not_found",
      statusCode: 404,
    })
  })

  test("the prompt a provider error carries never reaches the log", async () => {
    state.generateAiImage.mockRejectedValue(
      Object.assign(new Error("denied"), {
        requestBodyValues: { prompt: "secret campaign" },
      }),
    )

    await drawPostImage(base)

    expect(
      JSON.stringify(vi.mocked(logger.warn).mock.calls[0]?.[0]),
    ).not.toContain("secret campaign")
  })

  test("a safety refusal of the image AI ends the job as contentRejected with the provider's categories", async () => {
    state.generateAiImage.mockRejectedValue(
      Object.assign(new Error("refused"), {
        rejection: { categories: ["HARM_CATEGORY_HARASSMENT", "sexual"] },
      }),
    )

    await expect(drawPostImage(base)).resolves.toEqual({
      errorCode: "contentRejected",
      errorDetail: "HARM_CATEGORY_HARASSMENT, sexual",
    })
  })

  test("a safety refusal with no categories has no detail", async () => {
    state.generateAiImage.mockRejectedValue(
      Object.assign(new Error("refused"), { rejection: { categories: [] } }),
    )

    await expect(drawPostImage(base)).resolves.toEqual({
      errorCode: "contentRejected",
    })
  })

  test("a style reaches the prompt writer and the guard's request key", async () => {
    await drawPostImage({ ...base, style: "flatLay" })
    await drawPostImage(base)

    expect(state.writeImagePrompt.mock.calls[0][0].style).toBe("flatLay")
    expect(state.writeImagePrompt.mock.calls[1][0].style).toBeUndefined()
    const [styled, plain] = state.runGuardedAiCall.mock.calls
    expect(styled[0].idempotencyKey).not.toBe(plain[0].idempotencyKey)
  })

  test("a direction reaches the prompt writer and the guard's key, and the seller's own prompt wins over it", async () => {
    await drawPostImage({ ...base, direction: "wooden background" })
    await drawPostImage(base)
    await drawPostImage({ ...base, direction: "ignored", prompt: "a red cup" })

    expect(state.writeImagePrompt).toHaveBeenCalledTimes(2)
    expect(state.writeImagePrompt.mock.calls[0][0].direction).toBe(
      "wooden background",
    )
    const [withHint, plain] = state.runGuardedAiCall.mock.calls
    expect(withHint[0].idempotencyKey).not.toBe(plain[0].idempotencyKey)
    expect(state.generateAiImage.mock.calls[2][0].prompt).toBe("a red cup")
  })

  test("a style is added to the seller's own prompt, which is still sent without a writing call", async () => {
    await drawPostImage({ ...base, prompt: "a red cup", style: "minimal" })

    expect(state.writeImagePrompt).not.toHaveBeenCalled()
    expect(state.generateAiImage.mock.calls[0][0].prompt).toBe(
      "a red cup Look: minimal.",
    )
  })

  test("a lost claim rethrows so the job is not failed by this run", async () => {
    const controller = new AbortController()
    state.generateAiImage.mockImplementation(() => {
      controller.abort()
      return Promise.reject(new Error("aborted"))
    })

    await expect(
      drawPostImage({ ...base, signal: controller.signal }),
    ).rejects.toThrow("aborted")
  })
})
