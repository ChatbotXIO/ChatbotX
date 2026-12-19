import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import {
  APICallError,
  generateImage,
  generateSpeech,
  transcribe,
  wrapImageModel,
} from "ai"
import {
  MockImageModelV4,
  MockSpeechModelV4,
  MockTranscriptionModelV4,
} from "ai/test"
import { beforeEach, describe, expect, test, vi } from "vitest"

const logger = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}))
vi.mock("../src/logger", () => ({ logger }))

const resolvePlatformGrant = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/business/ai-platform/runtime", async () => {
  const client = await import("@chatbotx.io/business/ai-platform/client")
  return {
    ...client,
    resolvePlatformGrant,
    aiPlatformCreditService: { assertCanStart: vi.fn(), charge: vi.fn() },
  }
})

const { createPlatformImageMiddleware, createPlatformImageModel } =
  await import("../src/server/platform/image")
const {
  createPlatformSpeechModel,
  createPlatformTranscriptionModel,
  withPlatformSpeechBilling,
  withPlatformTranscriptionBilling,
} = await import("../src/server/platform/speech")

type Catalog =
  import("@chatbotx.io/business/ai-platform/client").PlatformAiCatalog

const catalog: Catalog = {
  openai: {
    chat: ["gpt-mini"],
    imageGenerate: ["gpt-image-2"],
    imageEdit: ["gpt-image-2"],
    speechToText: ["whisper-1"],
    textToSpeech: ["gpt-4o-mini-tts", "tts-1"],
  },
  gemini: { chat: ["flash"], imageGenerate: ["flash-image"] },
  claude: { chat: ["sonnet"] },
  deepseek: { chat: ["ds-flash"] },
}

const LEAKED_KEY = /sk-live-secret/
const context = { workspaceId: "ws-1", provider: "openai", model: "m" }

const billing = () => ({
  assertCanStart: vi.fn().mockResolvedValue(undefined),
  charge: vi.fn().mockResolvedValue(undefined),
})

const secretError = () =>
  new APICallError({
    message: "Incorrect API key provided: sk-live-secret",
    url: "https://api.openai.com/v1/images?key=sk-live-secret",
    requestBodyValues: { apiKey: "sk-live-secret" },
    statusCode: 401,
    responseBody: '{"error":{"message":"sk-live-secret","code":"bad_key"}}',
    isRetryable: false,
  })

const grant = (provider: string, models: string[]) => {
  const value = {
    workspaceId: "ws-1",
    ownerId: "a",
    tenantId: "1",
    provider,
    markupBps: 3000,
    free: false,
    models: models.map((model) => ({
      model,
      pricing: { type: "perCall" as const, microUsdPerCall: 40_000 },
    })),
    modelEntries: [],
    defaultModels: {},
    catalog,
  }
  Object.defineProperty(value, "apiKey", { value: "sk-test" })
  return value
}

const imageResult = () => ({
  images: ["aGVsbG8="],
  warnings: [],
  response: { timestamp: new Date(), modelId: "gpt-image-2", headers: {} },
})

const speechResult = () => ({
  audio: new Uint8Array([1, 2, 3]),
  warnings: [],
  response: { timestamp: new Date(), modelId: "tts-1" },
})

const transcriptResult = () => ({
  text: "hello",
  segments: [],
  language: "en",
  durationInSeconds: 1,
  warnings: [],
  response: { timestamp: new Date(), modelId: "whisper-1" },
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe("createPlatformImageMiddleware", () => {
  const imageModel = (doGenerate: () => Promise<unknown>) => {
    const fake = billing()
    const model = wrapImageModel({
      model: new MockImageModelV4({
        doGenerate: doGenerate as never,
      }),
      middleware: createPlatformImageMiddleware({ billing: fake, context }),
    })
    return { model, fake }
  }

  test("a call that returns an image is charged once (perCall)", async () => {
    const { model, fake } = imageModel(() => Promise.resolve(imageResult()))

    const { image } = await generateImage({ model, prompt: "a cat" })

    expect(image.base64).toBe("aGVsbG8=")
    expect(fake.assertCanStart).toHaveBeenCalledTimes(1)
    expect(fake.charge).toHaveBeenCalledTimes(1)
    expect(fake.charge).toHaveBeenCalledWith({})
  })

  test("passes combined text/image input and separate output tokens to billing", async () => {
    const { model, fake } = imageModel(() =>
      Promise.resolve({
        ...imageResult(),
        usage: { inputTokens: 1100, outputTokens: 300, totalTokens: 1400 },
      }),
    )
    await generateImage({ model, prompt: "edit image" })
    expect(fake.charge).toHaveBeenCalledWith({
      inputTokens: 1100,
      outputTokens: 300,
    })
  })

  test("no credits: the provider is never called and nothing is charged", async () => {
    const doGenerate = vi.fn(() => Promise.resolve(imageResult()))
    const { model, fake } = imageModel(doGenerate)
    fake.assertCanStart.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )

    await expect(
      generateImage({ model, prompt: "a cat", maxRetries: 0 }),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
    expect(doGenerate).not.toHaveBeenCalled()
    expect(fake.charge).not.toHaveBeenCalled()
  })

  test("a provider error is masked and not charged", async () => {
    const { model, fake } = imageModel(() => Promise.reject(secretError()))

    const error = await generateImage({
      model,
      prompt: "a cat",
      maxRetries: 0,
    }).catch((e: unknown) => e)

    expect(APICallError.isInstance(error)).toBe(true)
    expect(JSON.stringify(error)).not.toMatch(LEAKED_KEY)
    expect(String((error as Error).message)).not.toMatch(LEAKED_KEY)
    expect((error as APICallError).statusCode).toBe(401)
    expect(fake.charge).not.toHaveBeenCalled()
  })
})

describe("withPlatformSpeechBilling / withPlatformTranscriptionBilling", () => {
  test("text-to-speech: success charged once, keeps the model identity", async () => {
    const fake = billing()
    const model = withPlatformSpeechBilling(
      new MockSpeechModelV4({
        provider: "openai.speech",
        modelId: "tts-1",
        doGenerate: () => Promise.resolve(speechResult()) as never,
      }),
      { billing: fake, context },
    )

    const result = await generateSpeech({ model, text: "hi" })

    expect(result.audio.uint8Array).toEqual(new Uint8Array([1, 2, 3]))
    expect(model).toMatchObject({ provider: "openai.speech", modelId: "tts-1" })
    expect(fake.charge).toHaveBeenCalledTimes(1)
  })

  test("transcription passes native total text/audio input tokens without double-counting details", async () => {
    const fake = billing()
    const model = withPlatformTranscriptionBilling(
      new MockTranscriptionModelV4({
        doGenerate: () =>
          Promise.resolve({
            ...transcriptResult(),
            usage: {
              input_tokens: 120,
              output_tokens: 400,
              input_token_details: { text_tokens: 20, audio_tokens: 100 },
            },
          }) as never,
      }),
      { billing: fake, context },
    )
    await transcribe({ model, audio: new Uint8Array([1]) })
    expect(fake.charge).toHaveBeenCalledWith({
      audioDurationMs: 1000,
      inputTokens: 120,
      outputTokens: 400,
    })
  })

  test("text-to-speech: provider error masked, not charged", async () => {
    const fake = billing()
    const model = withPlatformSpeechBilling(
      new MockSpeechModelV4({
        doGenerate: () => Promise.reject(secretError()),
      }),
      { billing: fake, context },
    )

    const error = await generateSpeech({
      model,
      text: "hi",
      maxRetries: 0,
    }).catch((e: unknown) => e)

    expect(String((error as Error).message)).not.toMatch(LEAKED_KEY)
    expect(fake.charge).not.toHaveBeenCalled()
  })

  test.each([
    [0, 0],
    [-1, 1000],
    [Number.NaN, 1000],
    [Number.POSITIVE_INFINITY, 1000],
    [1.9996, 2000],
  ] as const)("normalizes duration %s before dispatching a charge", async (seconds, expected) => {
    const fake = billing()
    const model = withPlatformTranscriptionBilling(
      new MockTranscriptionModelV4({
        doGenerate: async () => ({
          ...transcriptResult(),
          usage: { type: "duration", seconds },
        }),
      }),
      { billing: fake, context },
    )
    await transcribe({ model, audio: new Uint8Array([1]) })
    expect(fake.charge).toHaveBeenCalledExactlyOnceWith({
      audioDurationMs: expected,
    })
  })
  test("speech-to-text uses reported duration once when both sources are present", async () => {
    const fake = billing()
    const model = withPlatformTranscriptionBilling(
      new MockTranscriptionModelV4({
        doGenerate: async () => ({
          ...transcriptResult(),
          usage: { type: "duration", seconds: 2.125 },
        }),
      }),
      { billing: fake, context },
    )
    await transcribe({ model, audio: new Uint8Array([1]) })
    expect(fake.charge).toHaveBeenCalledExactlyOnceWith({
      audioDurationMs: 2125,
    })
  })

  test("speech-to-text: success charged once; no credits refuses before the call", async () => {
    const fake = billing()
    const doGenerate = vi.fn(() => Promise.resolve(transcriptResult()))
    const model = withPlatformTranscriptionBilling(
      new MockTranscriptionModelV4({ doGenerate: doGenerate as never }),
      { billing: fake, context },
    )

    const result = await transcribe({ model, audio: new Uint8Array([1]) })
    expect(result.text).toBe("hello")
    expect(fake.charge).toHaveBeenCalledTimes(1)

    expect(fake.charge).toHaveBeenCalledWith({ audioDurationMs: 1000 })

    const refused = billing()
    refused.assertCanStart.mockRejectedValue(
      new AiPlatformError("creditsExhausted"),
    )
    doGenerate.mockClear()
    const refusedModel = withPlatformTranscriptionBilling(
      new MockTranscriptionModelV4({ doGenerate: doGenerate as never }),
      { billing: refused, context },
    )
    await expect(
      transcribe({
        model: refusedModel,
        audio: new Uint8Array([1]),
        maxRetries: 0,
      }),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
    expect(doGenerate).not.toHaveBeenCalled()
    expect(refused.charge).not.toHaveBeenCalled()
  })

  test("the wrapper has no doStream, so nothing streams around billing", () => {
    const model = withPlatformTranscriptionBilling(
      new MockTranscriptionModelV4({}),
      { billing: billing(), context },
    )
    expect("doStream" in model).toBe(false)
  })

  test("a failed charge is logged and the result is kept", async () => {
    const fake = billing()
    fake.charge.mockRejectedValue(new Error("db down"))
    const model = withPlatformSpeechBilling(
      new MockSpeechModelV4({
        doGenerate: () => Promise.resolve(speechResult()) as never,
      }),
      { billing: fake, context },
    )

    await expect(generateSpeech({ model, text: "hi" })).resolves.toBeDefined()
    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})

describe("AI Platform image / speech factories", () => {
  test("refuses token-priced OpenAI speech because the adapter reports no usage", async () => {
    const value = grant("openai", ["tts-1"])
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: {
        ...value,
        models: [
          {
            model: "tts-1",
            pricing: {
              type: "token",
              inputMicroUsdPer1M: 1_000_000,
              outputMicroUsdPer1M: 2_000_000,
            },
          },
        ],
      },
    })
    await expect(
      createPlatformSpeechModel({ workspaceId: "ws-1" }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
  })

  test("Generate Image with the default model on OpenAI", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("openai", ["gpt-image-2"]),
    })

    const result = await createPlatformImageModel({
      workspaceId: "ws-1",
      step: { stepType: "aiGenerateImage" },
      modelId: "",
      catalog,
    })

    expect(result).toMatchObject({ modelId: "gpt-image-2", provider: "openai" })
    expect(typeof result.model).toBe("object")
  })

  test("images while Claude is active: capabilityUnavailable", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("claude", ["sonnet"]),
    })

    await expect(
      createPlatformImageModel({
        workspaceId: "ws-1",
        step: { stepType: "aiEditImage" },
        catalog,
      }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
  })

  test("speech while Gemini is active: capabilityUnavailable", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("gemini", ["flash", "flash-image"]),
    })

    await expect(
      createPlatformSpeechModel({ workspaceId: "ws-1", catalog }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
    await expect(
      createPlatformTranscriptionModel({ workspaceId: "ws-1", catalog }),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
  })

  test("speech / transcription on OpenAI keep an enabled model the step names", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: true,
      grant: grant("openai", ["whisper-1", "gpt-4o-mini-tts", "tts-1"]),
    })

    const speech = await createPlatformSpeechModel({
      workspaceId: "ws-1",
      modelId: "tts-1",
      catalog,
    })
    const transcription = await createPlatformTranscriptionModel({
      workspaceId: "ws-1",
      catalog,
    })

    expect(speech).toMatchObject({ modelId: "tts-1", provider: "openai" })
    expect(speech.model.modelId).toBe("tts-1")
    expect(transcription.modelId).toBe("whisper-1")
  })

  test("a grant refusal is an AiPlatformError", async () => {
    resolvePlatformGrant.mockResolvedValue({
      ok: false,
      reason: "notConfigured",
    })

    await expect(
      createPlatformTranscriptionModel({ workspaceId: "ws-1", catalog }),
    ).rejects.toBeInstanceOf(AiPlatformError)
  })
})
