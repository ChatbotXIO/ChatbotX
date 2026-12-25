import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import sharp from "sharp"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  aiFindBy: vi.fn(),
  checkPlatformAudio: vi.fn(),
  createAIImageModelInstance: vi.fn(),
  createPlatformImageModel: vi.fn(),
  createPlatformSpeechModel: vi.fn(),
  createPlatformTranscriptionModel: vi.fn(),
  downloadWithByteLimit: vi.fn(),
  generateImage: vi.fn(),
  generateSpeech: vi.fn(),
  getAIModel: vi.fn(),
  logProviderError: vi.fn(),
  putObject: vi.fn(),
  readCustomFieldValue: vi.fn(),
  saveAudio: vi.fn(),
  transcribe: vi.fn(),
}))

vi.mock("../src/heavy/handlers/platform-audio", () => ({
  checkPlatformAudio: mocks.checkPlatformAudio,
}))
vi.mock("@chatbotx.io/ai", () => ({
  aiProviders: {
    enum: { openai: "openai", gemini: "gemini", muse: "muse" },
  },
  aiTimeouts: { aiTotal: 30_000 },
}))
vi.mock("@chatbotx.io/ai/server", () => ({
  aiIntegrationService: { findBy: mocks.aiFindBy },
  createAIImageModelInstance: mocks.createAIImageModelInstance,
  getAIModel: mocks.getAIModel,
  inspectMuseWav: vi.fn(),
  MuseTranscribeError: class extends Error {},
  MuseWavFormatError: class extends Error {},
  transcribeWithMuse: vi.fn(),
}))
vi.mock("@chatbotx.io/ai/platform", () => ({
  createPlatformImageModel: mocks.createPlatformImageModel,
  createPlatformSpeechModel: mocks.createPlatformSpeechModel,
  createPlatformTranscriptionModel: mocks.createPlatformTranscriptionModel,
}))
vi.mock("@chatbotx.io/business", () => ({
  resolveTenantSettings: vi.fn(async () => ({ storageUrl: "https://cdn" })),
}))
vi.mock("@chatbotx.io/business/utils", () => ({
  getPublicFileUrl: (path: string, base: string) => `${base}/${path}`,
}))
vi.mock("@chatbotx.io/business/error-log", () => ({
  logProviderError: mocks.logProviderError,
}))
vi.mock("ai", () => ({
  generateImage: mocks.generateImage,
  generateSpeech: mocks.generateSpeech,
  NoSpeechGeneratedError: class extends Error {},
  transcribe: mocks.transcribe,
}))
vi.mock("../src/env", () => ({
  env: {
    HEAVY_MAX_IMAGE_BYTES: 10 * 1024 * 1024,
    HEAVY_MAX_AUDIO_BYTES: 25 * 1024 * 1024,
    MUSE_TRANSCRIBE_TIMEOUT_MS: 540_000,
  },
}))
vi.mock("../src/integration/utils/contact", () => ({
  getIntegrationContext: vi.fn(async () => ({
    storagePrefix: "ws-1",
    uploader: { putObject: mocks.putObject },
  })),
  readCustomFieldValue: mocks.readCustomFieldValue,
}))
vi.mock("../src/integration/handlers/text-to-speech/storage", () => ({
  textToSpeechStorageService: { saveAudio: mocks.saveAudio },
}))
vi.mock("../src/heavy/handlers/bounded-download", () => ({
  downloadWithByteLimit: mocks.downloadWithByteLimit,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const { generateImageOutput } = await import(
  "../src/heavy/handlers/generate-image"
)
const { editImageOutput } = await import("../src/heavy/handlers/edit-image")
const { speechToTextOutput } = await import(
  "../src/heavy/handlers/speech-to-text"
)
const { textToSpeechOutput } = await import(
  "../src/heavy/handlers/text-to-speech"
)
const { isRetryableHeavyError } = await import("../src/heavy/handlers/errors")
const { recordHeavyAIStepProviderError } = await import(
  "../src/heavy/handlers/provider-error"
)
const { getPlatformImageSize } = await import(
  "../src/heavy/handlers/image-options"
)
const { getSpeechToTextAttemptTimeoutMs } = await import(
  "../src/heavy/timeouts"
)

const conversation = { id: "conv-1", workspaceId: "ws-1", contactId: "c-1" }
const contactInbox = { id: "ci-1" }

const pngBytes = () =>
  sharp({
    create: {
      width: 8,
      height: 8,
      channels: 3,
      background: { r: 10, g: 120, b: 30 },
    },
  })
    .png()
    .toBuffer()

const generateStep = (overrides: Record<string, unknown> = {}) => ({
  id: "step-1",
  stepType: "aiGenerateImage",
  provider: "aiPlatform",
  model: "",
  prompt: "A cat",
  size: "3:2",
  quality: "hd",
  outputFieldId: "out",
  ...overrides,
})

const editStep = (overrides: Record<string, unknown> = {}) => ({
  id: "step-2",
  stepType: "aiEditImage",
  provider: "aiPlatform",
  model: "",
  inputFieldId: "in",
  prompt: "Make it blue",
  size: "1:1",
  quality: "low",
  outputFieldId: "out",
  ...overrides,
})

const refusal = () => new AiPlatformError("creditsExhausted")

beforeEach(async () => {
  vi.clearAllMocks()
  const image = {
    uint8Array: new Uint8Array(await pngBytes()),
    mediaType: "image/png",
  }
  mocks.generateImage.mockResolvedValue({ image, images: [image] })
  mocks.createPlatformImageModel.mockResolvedValue({
    model: "platform-image-model",
    modelId: "image-alias",
    providerModelId: "gpt-image-2",
    provider: "openai",
  })
})

describe("getPlatformImageSize", () => {
  test("maps the neutral size to the active provider", () => {
    expect(getPlatformImageSize("openai", "1:1")).toEqual({ size: "1024x1024" })
    expect(getPlatformImageSize("openai", "3:2")).toEqual({ size: "1536x1024" })
    expect(getPlatformImageSize("openai", "2:3")).toEqual({ size: "1024x1536" })
    expect(getPlatformImageSize("gemini", "2:3")).toEqual({
      aspectRatio: "2:3",
    })
    expect(getPlatformImageSize("openai", "auto")).toEqual({})
    // A size saved for one BYOK provider is not sent on the platform.
    expect(getPlatformImageSize("gemini", "1024x1024")).toEqual({})
  })
})

describe("Generate Image on the AI Platform", () => {
  test("only the factory is called, with the step's model; OpenAI gets pixel size and quality", async () => {
    const url = await generateImageOutput({
      conversation,
      contactInbox,
      step: generateStep(),
    } as never)

    expect(mocks.aiFindBy).not.toHaveBeenCalled()
    expect(mocks.createAIImageModelInstance).not.toHaveBeenCalled()
    expect(mocks.createPlatformImageModel).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      step: { stepType: "aiGenerateImage" },
      modelId: "",
    })
    expect(mocks.generateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "platform-image-model",
        size: "1536x1024",
        aspectRatio: undefined,
        providerOptions: { openai: { quality: "high" } },
      }),
    )
    expect(url).toContain("https://cdn/")
  })

  test("Gemini gets an aspect ratio and no quality", async () => {
    mocks.createPlatformImageModel.mockResolvedValue({
      model: "gemini-model",
      modelId: "gemini-3.1-flash-image",
      providerModelId: "gemini-3.1-flash-image",
      provider: "gemini",
    })

    await generateImageOutput({
      conversation,
      contactInbox,
      step: generateStep({ size: "2:3" }),
    } as never)

    expect(mocks.generateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "gemini-model",
        aspectRatio: "2:3",
        size: undefined,
        providerOptions: undefined,
      }),
    )
  })

  test("a refusal is thrown as is and nothing is drawn", async () => {
    mocks.createPlatformImageModel.mockRejectedValue(refusal())

    await expect(
      generateImageOutput({
        conversation,
        contactInbox,
        step: generateStep(),
      } as never),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
    expect(mocks.generateImage).not.toHaveBeenCalled()
    expect(mocks.putObject).not.toHaveBeenCalled()
  })
})

describe("Edit Image on the AI Platform", () => {
  test("only the factory is called; the edit gets the mapped size and quality", async () => {
    mocks.readCustomFieldValue.mockResolvedValue("https://example.com/in.png")
    mocks.downloadWithByteLimit.mockResolvedValue({ buffer: await pngBytes() })

    await editImageOutput({
      conversation,
      contactInbox,
      step: editStep(),
    } as never)

    expect(mocks.aiFindBy).not.toHaveBeenCalled()
    expect(mocks.createPlatformImageModel).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      step: { stepType: "aiEditImage" },
      modelId: "",
    })
    expect(mocks.generateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "platform-image-model",
        size: "1024x1024",
        providerOptions: { openai: { quality: "low" } },
      }),
    )
  })

  test("a refusal is thrown before the input image is downloaded", async () => {
    mocks.readCustomFieldValue.mockResolvedValue("https://example.com/in.png")
    mocks.createPlatformImageModel.mockRejectedValue(
      new AiPlatformError("capabilityUnavailable"),
    )

    await expect(
      editImageOutput({
        conversation,
        contactInbox,
        step: editStep(),
      } as never),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
    expect(mocks.downloadWithByteLimit).not.toHaveBeenCalled()
    expect(mocks.generateImage).not.toHaveBeenCalled()
  })
})

describe("Speech to Text on the AI Platform", () => {
  const sttStep = {
    id: "step-3",
    stepType: "aiSpeechToText",
    provider: "aiPlatform",
    model: "",
    inputFieldId: "audio",
    outputFieldId: "text",
  }

  test("transcribes with the factory's model, no AI integration", async () => {
    mocks.readCustomFieldValue.mockResolvedValue("https://example.com/a.ogg")
    mocks.createPlatformTranscriptionModel.mockResolvedValue({
      model: "platform-stt",
      modelId: "whisper-1",
      provider: "openai",
    })
    mocks.downloadWithByteLimit.mockResolvedValue({
      buffer: Buffer.from([1, 2, 3]),
    })
    mocks.transcribe.mockResolvedValue({ text: "xin chào" })

    const text = await speechToTextOutput({
      conversation,
      contactInbox,
      sessionId: "job-1",
      step: sttStep,
    } as never)

    expect(text).toBe("xin chào")
    expect(mocks.checkPlatformAudio).toHaveBeenCalledOnce()
    expect(mocks.aiFindBy).not.toHaveBeenCalled()
    expect(mocks.createPlatformTranscriptionModel).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      modelId: "",
    })
    expect(mocks.transcribe).toHaveBeenCalledWith(
      expect.objectContaining({ model: "platform-stt" }),
    )
  })

  test("a refusal is thrown before the audio is downloaded", async () => {
    mocks.readCustomFieldValue.mockResolvedValue("https://example.com/a.ogg")
    mocks.createPlatformTranscriptionModel.mockRejectedValue(
      new AiPlatformError("capabilityUnavailable"),
    )

    await expect(
      speechToTextOutput({
        conversation,
        contactInbox,
        sessionId: "job-1",
        step: sttStep,
      } as never),
    ).rejects.toMatchObject({ reason: "capabilityUnavailable" })
    expect(mocks.downloadWithByteLimit).not.toHaveBeenCalled()
    expect(mocks.transcribe).not.toHaveBeenCalled()
  })

  test("a rejected audio preflight spends no transcription call", async () => {
    mocks.readCustomFieldValue.mockResolvedValue(
      "https://example.com/oversized.ogg",
    )
    mocks.createPlatformTranscriptionModel.mockResolvedValue({
      model: "platform-stt",
      modelId: "whisper-1",
      provider: "openai",
    })
    mocks.downloadWithByteLimit.mockResolvedValue({
      buffer: Buffer.from([1, 2, 3]),
    })
    mocks.checkPlatformAudio.mockRejectedValueOnce(refusal())
    await expect(
      speechToTextOutput({
        conversation,
        contactInbox,
        sessionId: "job-2",
        step: sttStep,
      } as never),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
    expect(mocks.transcribe).not.toHaveBeenCalled()
    expect(mocks.aiFindBy).not.toHaveBeenCalled()
  })

  test("uses the OpenAI attempt timeout", () => {
    expect(getSpeechToTextAttemptTimeoutMs("aiPlatform")).toBe(30_000)
  })
})

describe("Text to Speech on the AI Platform", () => {
  const ttsStep = {
    id: "step-4",
    stepType: "aiTextToSpeech",
    provider: "aiPlatform",
    model: "",
    message: "Xin chào",
    voiceType: "alloy",
    voiceTone: "cheerful",
    outputFieldId: "audio",
  }

  test("speaks with the factory's model; the tone follows the model actually run", async () => {
    mocks.createPlatformSpeechModel.mockResolvedValue({
      model: "platform-tts",
      modelId: "voice-vn",
      providerModelId: "gpt-4o-mini-tts",
      provider: "openai",
    })
    mocks.generateSpeech.mockResolvedValue({
      audio: { uint8Array: new Uint8Array([1]), mediaType: "audio/mpeg" },
    })
    mocks.saveAudio.mockResolvedValue({ publicUrl: "https://cdn/a.mp3" })

    const url = await textToSpeechOutput({
      conversation,
      contactInbox,
      step: ttsStep,
    } as never)

    expect(url).toBe("https://cdn/a.mp3")
    expect(mocks.aiFindBy).not.toHaveBeenCalled()
    expect(mocks.generateSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "platform-tts",
        voice: "alloy",
        instructions: "cheerful",
      }),
    )
  })

  test("a refusal during the paid speech request leaves no output and never switches to BYOK", async () => {
    mocks.createPlatformSpeechModel.mockResolvedValue({
      model: "platform-tts",
      modelId: "voice-vn",
      providerModelId: "tts-1",
      provider: "openai",
    })
    mocks.generateSpeech.mockRejectedValueOnce(refusal())
    await expect(
      textToSpeechOutput({
        conversation,
        contactInbox,
        step: ttsStep,
      } as never),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
    expect(mocks.generateSpeech).toHaveBeenCalledTimes(1)
    expect(mocks.saveAudio).not.toHaveBeenCalled()
    expect(mocks.aiFindBy).not.toHaveBeenCalled()
  })

  test("a remapped Platform alias does not send tone to tts-1", async () => {
    mocks.createPlatformSpeechModel.mockResolvedValue({
      model: "tts",
      modelId: "voice-vn",
      providerModelId: "tts-1",
      provider: "openai",
    })
    mocks.generateSpeech.mockResolvedValue({
      audio: { uint8Array: new Uint8Array([1]), mediaType: "audio/mpeg" },
    })
    mocks.saveAudio.mockResolvedValue({ publicUrl: "https://cdn/a.mp3" })
    await textToSpeechOutput({
      conversation,
      contactInbox,
      step: { ...ttsStep, model: "voice-vn" },
    } as never)
    expect(mocks.generateSpeech).toHaveBeenCalledWith(
      expect.objectContaining({ instructions: undefined }),
    )
  })

  test("a refusal is thrown and nothing is saved", async () => {
    mocks.createPlatformSpeechModel.mockRejectedValue(refusal())

    await expect(
      textToSpeechOutput({
        conversation,
        contactInbox,
        step: ttsStep,
      } as never),
    ).rejects.toMatchObject({ reason: "creditsExhausted" })
    expect(mocks.generateSpeech).not.toHaveBeenCalled()
    expect(mocks.saveAudio).not.toHaveBeenCalled()
  })
})

describe("AI Platform refusals in the heavy worker", () => {
  test("are never retried", () => {
    for (const reason of [
      "creditsExhausted",
      "workspaceDisabled",
      "notConfigured",
      "capabilityUnavailable",
    ] as const) {
      expect(isRetryableHeavyError(new AiPlatformError(reason))).toBe(false)
    }
  })

  test("are written to the Error Log as ai-platform with the readable message", async () => {
    const error = refusal()

    await recordHeavyAIStepProviderError({
      provider: "aiPlatform",
      workspaceId: "ws-1",
      contactId: "c-1",
      sourceId: "psid-1",
      error,
    })

    expect(mocks.logProviderError).toHaveBeenCalledWith({
      provider: "ai-platform",
      workspaceId: "ws-1",
      contactId: "c-1",
      sourceId: "psid-1",
      error,
    })
    expect(error.message).toContain("AI credits")
  })
})
