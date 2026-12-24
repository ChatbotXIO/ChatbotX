import { createPlatformSpeechModel } from "@chatbotx.io/ai/platform"
import {
  type SpeechModelInstance,
  speechProviders,
} from "@chatbotx.io/ai/server"
import { elevenLabsFailureOf } from "@chatbotx.io/business"
import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import type {
  VoiceFailureReason,
  VoiceSkippedReason,
} from "@chatbotx.io/database/partials"
import { platformSpeechVoices } from "@chatbotx.io/flow-config"
import {
  ELEVENLABS_MODELS,
  isElevenLabsModel,
} from "@chatbotx.io/utils/elevenlabs"
import { APICallError, generateSpeech } from "ai"
import { logger } from "../../lib/logger"

export const VOICE_MIME_TYPE = "audio/mpeg"

/** One scene's speech must finish in this long, or the video is made without sound. */
const SCENE_SPEECH_TIMEOUT_MS = 60_000
/** A rate or concurrency limit is asked again after these waits (1 s, then 3 s). */
const RATE_LIMIT_RETRY_DELAYS_MS = [1000, 3000]
const ELEVENLABS = "elevenlabs"

/** The speech model and the voice the workspace's voice-over uses. */
export type Speaker = {
  /** The most text one request takes, when the model has a limit. */
  maxChars: number | null
  model: SpeechModelInstance | (() => Promise<SpeechModelInstance>)
  provider: string
  /** An OpenAI voice name, or an ElevenLabs voice id. */
  voice: string
}

/** A scene's speech failed for a reason the seller can act on. */
export class VoiceFailure extends Error {
  readonly reason: VoiceFailureReason

  constructor(reason: VoiceFailureReason, options?: { cause: unknown }) {
    super(reason, options)
    this.name = "VoiceFailure"
    this.reason = reason
  }
}

/** What the job fixed when it was made (`AiMediaJob.input.speech`). */
type SpeechSnapshot = {
  platform?: Parameters<typeof createPlatformSpeechModel>[0]["expected"]
  model: string
  provider: string
  voice?: string
} | null

/**
 * The voice-over's speaker: exactly the speech the job fixed when it was made
 * (`choice`). A provider that is no longer connected, or a voice it lacks,
 * skips the voice with a reason and never falls to another provider, so a
 * choice changed while the job waited cannot charge another account. Why there
 * is no speaker is answered with a reason: the video is then rendered without
 * sound and the seller is told why.
 */
export async function resolveSpeechModel(
  workspaceId: string,
  choice: SpeechSnapshot,
): Promise<{ speaker: Speaker } | { reason: VoiceSkippedReason }> {
  if (choice === null) {
    return { reason: "voiceNotConnected" }
  }
  if (choice.provider === "aiPlatform") {
    const expected = choice.platform
    if (!expected) {
      return { reason: "voiceNotConnected" }
    }
    if (
      !(
        choice.voice &&
        platformSpeechVoices(expected.providerModelId).some(
          (voice) => voice === choice.voice,
        )
      )
    ) {
      return { reason: "voiceNotFound" }
    }
    return {
      speaker: {
        provider: "aiPlatform",
        voice: choice.voice,
        maxChars: 4096,
        // Resolve only for scenes without saved audio. Every scene gets a fresh credit check.
        model: async () =>
          (
            await createPlatformSpeechModel({
              workspaceId,
              modelId: choice.model,
              expected,
            })
          ).model,
      },
    }
  }
  const provider = speechProviders[choice.provider]
  if (!provider) {
    return { reason: "voiceNotConnected" }
  }
  if (!choice.voice) {
    // A default or saved choice always has a voice; ElevenLabs may lack one
    // when its voice list could not be loaded.
    logger.warn(
      { workspaceId },
      "[post-studio] voice choice has no voice, video rendered without sound",
    )
    return { reason: "voiceNotFound" }
  }
  const model = await provider({ model: choice.model, workspaceId })
  if (!model) {
    return { reason: "voiceNotConnected" }
  }
  return {
    speaker: {
      maxChars:
        choice.provider === ELEVENLABS && isElevenLabsModel(model.modelId)
          ? ELEVENLABS_MODELS[model.modelId].maxChars
          : null,
      model,
      provider: choice.provider,
      voice: choice.voice,
    },
  }
}

/**
 * ElevenLabs' `language_code` (ISO 639-1, "used to enforce a language for the
 * model and text normalization"; a model that does not support it ignores it,
 * per the text-to-speech reference), so a short or unaccented sentence is not
 * read in the wrong language. The AI SDK sends `language` as `language_code`.
 * OpenAI takes no language: nothing is sent to it.
 */
const languageOf = (props: {
  language?: string
  speaker: Speaker
}): { language?: string } => {
  const primary = props.language?.split("-")[0]?.toLowerCase()
  return primary && props.speaker.provider === ELEVENLABS
    ? { language: primary }
    : {}
}

/** One sentence as MP3 bytes. Throws when the provider fails or returns nothing. */
export async function speak(props: {
  /** The post's language (BCP-47); omitted, the provider detects it from the text. */
  language?: string
  signal: AbortSignal
  speaker: Speaker
  text: string
}): Promise<Buffer> {
  const result = await generateSpeech({
    abortSignal: AbortSignal.any([
      props.signal,
      AbortSignal.timeout(SCENE_SPEECH_TIMEOUT_MS),
    ]),
    maxRetries: 0,
    model:
      typeof props.speaker.model === "function"
        ? await props.speaker.model()
        : props.speaker.model,
    text: props.text,
    voice: props.speaker.voice,
    ...languageOf(props),
  })
  const audio = Buffer.from(result.audio.uint8Array)
  if (audio.byteLength === 0) {
    throw new Error("Empty audio payload from the speech provider")
  }
  return audio
}

const failureOf = (err: unknown, speaker: Speaker): VoiceFailureReason => {
  if (isAiPlatformError(err) && err.reason === "creditsExhausted") {
    return "voiceCreditsExhausted"
  }
  return speaker.provider === ELEVENLABS && APICallError.isInstance(err)
    ? elevenLabsFailureOf({ body: err.responseBody, status: err.statusCode })
    : "voiceFailed"
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = globalThis.setTimeout(resolve, ms)
    signal.addEventListener(
      "abort",
      () => {
        globalThis.clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })

/**
 * {@link speak}, with a failure turned into its reason (`VoiceFailure`). A rate
 * or concurrency limit of ElevenLabs is asked again twice (after 1 s, then
 * 3 s) before it counts as a failure. An abort passes through unchanged.
 */
export async function speakScene(props: {
  language?: string
  signal: AbortSignal
  speaker: Speaker
  text: string
}): Promise<Buffer> {
  for (const delay of [...RATE_LIMIT_RETRY_DELAYS_MS, null]) {
    try {
      return await speak(props)
    } catch (err) {
      if (props.signal.aborted) {
        throw err
      }
      const reason = failureOf(err, props.speaker)
      if (reason !== "voiceRateLimited" || delay === null) {
        throw new VoiceFailure(reason, { cause: err })
      }
      await wait(delay, props.signal)
    }
  }
  throw new VoiceFailure("voiceFailed")
}
