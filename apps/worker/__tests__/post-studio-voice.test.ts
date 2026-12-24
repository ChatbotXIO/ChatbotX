import { AiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  platform: vi.fn(),
  elevenlabs: vi.fn(),
  generateSpeech: vi.fn(),
  openai: vi.fn(),
  warn: vi.fn(),
}))

class MockAPICallError extends Error {
  readonly responseBody?: string
  readonly statusCode?: number
  constructor(statusCode: number, responseBody?: string) {
    super(`HTTP ${statusCode}`)
    this.statusCode = statusCode
    this.responseBody = responseBody
  }
  static isInstance(error: unknown): error is MockAPICallError {
    return error instanceof MockAPICallError
  }
}

vi.mock("@chatbotx.io/business", async () => ({
  // The real mapping: it is what decides the reason shown to the seller.
  elevenLabsFailureOf: (
    await import("../../../packages/business/src/integration-elevenlabs/errors")
  ).elevenLabsFailureOf,
}))
vi.mock("@chatbotx.io/ai/platform", () => ({
  createPlatformSpeechModel: state.platform,
}))
vi.mock("@chatbotx.io/ai/server", () => ({
  speechProviders: { elevenlabs: state.elevenlabs, openai: state.openai },
}))
vi.mock("../src/lib/logger", () => ({ logger: { warn: state.warn } }))
vi.mock("ai", () => ({
  APICallError: MockAPICallError,
  generateSpeech: state.generateSpeech,
}))

const { resolveSpeechModel, speak, speakScene, VoiceFailure } = await import(
  "../src/post-studio/video/voice"
)

const signal = () => new AbortController().signal
const eleven = (extra: object = {}) => ({
  maxChars: 5000,
  model: { modelId: "eleven_v3" },
  provider: "elevenlabs",
  voice: "vi-voice",
  ...extra,
})

beforeEach(() => {
  vi.resetAllMocks()
  state.openai.mockResolvedValue({ modelId: "tts-1-hd" })
  state.elevenlabs.mockResolvedValue({ modelId: "eleven_v3" })
})

describe("resolveSpeechModel", () => {
  test("Platform revalidates the saved payer and model for each new scene", async () => {
    const platform = {
      provider: "openai" as const,
      ownerId: "owner",
      tenantId: "tenant",
      free: false,
      providerModelId: "tts-1",
    }
    const resolved = await resolveSpeechModel("w1", {
      provider: "aiPlatform",
      model: "alias",
      voice: "nova",
      platform,
    })
    if (!("speaker" in resolved)) {
      throw new Error(resolved.reason)
    }
    expect(state.platform).not.toHaveBeenCalled()
    state.platform.mockResolvedValue({ model: { modelId: "tts-1" } })
    state.generateSpeech
      .mockResolvedValueOnce({ audio: { uint8Array: new Uint8Array([42]) } })
      .mockRejectedValueOnce(new AiPlatformError("creditsExhausted"))
    const scene = {
      speaker: resolved.speaker,
      signal: signal(),
      text: "Welcome",
    }
    await expect(speakScene(scene)).resolves.toEqual(Buffer.from([42]))
    await expect(speakScene(scene)).rejects.toMatchObject({
      reason: "voiceCreditsExhausted",
    })
    expect(state.platform).toHaveBeenCalledTimes(2)
    expect(state.platform).toHaveBeenCalledWith({
      workspaceId: "w1",
      modelId: "alias",
      expected: platform,
    })
    expect(state.openai).not.toHaveBeenCalled()
  })

  test("OpenAI: the model and the voice the job fixed", async () => {
    const resolved = await resolveSpeechModel("w1", {
      model: "tts-1-hd",
      provider: "openai",
      voice: "nova",
    })

    expect(state.openai).toHaveBeenCalledWith({
      model: "tts-1-hd",
      workspaceId: "w1",
    })
    expect(resolved).toEqual({
      speaker: {
        maxChars: null,
        model: { modelId: "tts-1-hd" },
        provider: "openai",
        voice: "nova",
      },
    })
  })

  test("ElevenLabs: its model's character limit and the voice id, never another provider", async () => {
    expect(
      await resolveSpeechModel("w1", {
        model: "eleven_v3",
        provider: "elevenlabs",
        voice: "vi-voice",
      }),
    ).toEqual({
      speaker: {
        maxChars: 5000,
        model: { modelId: "eleven_v3" },
        provider: "elevenlabs",
        voice: "vi-voice",
      },
    })
    expect(state.elevenlabs).toHaveBeenCalledWith({
      model: "eleven_v3",
      workspaceId: "w1",
    })
    expect(state.openai).not.toHaveBeenCalled()
  })

  test("a provider that is no longer connected is voiceNotConnected, not another provider", async () => {
    state.elevenlabs.mockResolvedValue(null)

    expect(
      await resolveSpeechModel("w1", {
        model: "eleven_v3",
        provider: "elevenlabs",
        voice: "vi-voice",
      }),
    ).toEqual({ reason: "voiceNotConnected" })
    expect(state.openai).not.toHaveBeenCalled()
  })

  test("nothing could read when the job was made: silent even if one is connected now", async () => {
    expect(await resolveSpeechModel("w1", null)).toEqual({
      reason: "voiceNotConnected",
    })
  })

  test("a choice with no voice is voiceNotFound and logged, unlike the normal skip", async () => {
    expect(
      await resolveSpeechModel("w1", {
        model: "eleven_v3",
        provider: "elevenlabs",
      }),
    ).toEqual({ reason: "voiceNotFound" })
    expect(state.warn).toHaveBeenCalledWith(
      { workspaceId: "w1" },
      expect.stringContaining("no voice"),
    )
  })
})

describe("speak", () => {
  test("reads the text in the speaker's voice, with a 60 s limit per scene and no hidden retries", async () => {
    state.generateSpeech.mockResolvedValue({
      audio: { uint8Array: new Uint8Array([1, 2, 3]) },
    })

    const audio = await speak({
      signal: signal(),
      speaker: eleven() as never,
      text: "Hello",
    })

    expect(state.generateSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        maxRetries: 0,
        text: "Hello",
        voice: "vi-voice",
      }),
    )
    expect(audio.byteLength).toBe(3)
  })

  test("ElevenLabs is told the post's language as its ISO 639-1 code; OpenAI and a post without one get none", async () => {
    state.generateSpeech.mockResolvedValue({
      audio: { uint8Array: new Uint8Array([1]) },
    })
    const sent = async (speaker: object, language?: string) => {
      state.generateSpeech.mockClear()
      await speak({
        language,
        signal: signal(),
        speaker: speaker as never,
        text: "Hi",
      })
      return state.generateSpeech.mock.calls[0]?.[0]
    }

    expect(await sent(eleven(), "pt-BR")).toMatchObject({ language: "pt" })
    expect(await sent(eleven(), "vi")).toMatchObject({ language: "vi" })
    expect(await sent(eleven())).not.toHaveProperty("language")
    expect(await sent(eleven({ provider: "openai" }), "vi")).not.toHaveProperty(
      "language",
    )
  })

  test("an empty answer is an error", async () => {
    state.generateSpeech.mockResolvedValue({
      audio: { uint8Array: new Uint8Array() },
    })

    await expect(
      speak({ signal: signal(), speaker: eleven() as never, text: "Hi" }),
    ).rejects.toThrow("Empty audio")
  })
})

describe("speakScene", () => {
  const ok = { audio: { uint8Array: new Uint8Array([1]) } }
  const run = () =>
    speakScene({ signal: signal(), speaker: eleven() as never, text: "Hi" })
  const body = (code: string) => JSON.stringify({ detail: { code } })

  test.each([
    [401, body("invalid_api_key"), "voiceKeyInvalid"],
    [
      401,
      JSON.stringify({ detail: { status: "quota_exceeded" } }),
      "voiceQuotaExceeded",
    ],
    [402, undefined, "voiceQuotaExceeded"],
    [404, body("voice_not_found"), "voiceNotFound"],
    [500, undefined, "voiceFailed"],
  ])("%s becomes %s, with no retry", async (status, responseBody, reason) => {
    state.generateSpeech.mockRejectedValue(
      new MockAPICallError(status, responseBody),
    )

    await expect(run()).rejects.toMatchObject({ reason })
    expect(state.generateSpeech).toHaveBeenCalledTimes(1)
  })

  test("a rate limit is asked again after 1 s, then 3 s, and then succeeds", async () => {
    vi.useFakeTimers()
    state.generateSpeech
      .mockRejectedValueOnce(
        new MockAPICallError(429, body("rate_limit_exceeded")),
      )
      .mockRejectedValueOnce(
        new MockAPICallError(429, body("concurrent_limit_exceeded")),
      )
      .mockResolvedValueOnce(ok)

    const result = run()
    await vi.advanceTimersByTimeAsync(999)
    expect(state.generateSpeech).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(state.generateSpeech).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2999)
    expect(state.generateSpeech).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)

    await expect(result).resolves.toBeInstanceOf(Buffer)
    expect(state.generateSpeech).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })

  test("a rate limit that lasts is voiceRateLimited after 2 retries", async () => {
    vi.useFakeTimers()
    state.generateSpeech.mockRejectedValue(new MockAPICallError(429))

    const result = run()
    const settled = result.catch((err: unknown) => err)
    await vi.advanceTimersByTimeAsync(4000)

    expect(await settled).toMatchObject({ reason: "voiceRateLimited" })
    expect(state.generateSpeech).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })

  test("OpenAI failures are voiceFailed and never retried", async () => {
    state.generateSpeech.mockRejectedValue(new MockAPICallError(429))

    await expect(
      speakScene({
        signal: signal(),
        speaker: eleven({ provider: "openai" }) as never,
        text: "Hi",
      }),
    ).rejects.toBeInstanceOf(VoiceFailure)
    expect(state.generateSpeech).toHaveBeenCalledTimes(1)
  })

  test("an abort passes through and is not turned into a reason", async () => {
    const controller = new AbortController()
    controller.abort(new Error("claim lost"))
    state.generateSpeech.mockRejectedValue(new Error("aborted"))

    await expect(
      speakScene({
        signal: controller.signal,
        speaker: eleven() as never,
        text: "Hi",
      }),
    ).rejects.toThrow("aborted")
  })
})
