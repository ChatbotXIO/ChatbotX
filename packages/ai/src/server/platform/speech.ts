import {
  AiPlatformError,
  providerModelKey,
} from "@chatbotx.io/business/ai-platform/runtime"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import type { SpeechModel, TranscriptionModel } from "ai"
import { logger } from "../../logger"
import { normalizeAIModelId } from "../factory"
import {
  type PlatformRun,
  platformProviderOf,
  resolvePlatformRun,
} from "./language-model"
import {
  boundedSignal,
  createPlatformCallGuard,
  mediaTokenUsage,
  requireWithinLimit,
  responseEvidence,
  runPlatformCall,
} from "./middleware"

type SpeechModelV4 = Extract<SpeechModel, { specificationVersion: "v4" }>
type TranscriptionModelV4 = Extract<
  TranscriptionModel,
  { specificationVersion: "v4" }
>

export type PlatformSpeechModel = {
  providerModelId: string
  /** Text-to-speech model under the run's credit rules. */
  model: SpeechModelV4
  /** The model actually run (the default when the step named none). */
  modelId: string
  provider: PlatformAiProvider
}

export type PlatformTranscriptionModel = {
  /** Speech-to-text model under the run's credit rules. */
  model: TranscriptionModelV4
  /** The model actually run (the default when the step named none). */
  modelId: string
  provider: PlatformAiProvider
}

/**
 * `ai@7` has no `wrapSpeechModel` / `wrapTranscriptionModel`, so the model is
 * wrapped by hand: a plain object that delegates `doGenerate` (the only call
 * `generateSpeech` / `transcribe` make) under the run's credit rules
 * (`runPlatformCall`: credits checked first, a success charged once at the
 * model's configured price, an error masked and never charged). `doStream` is
 * left out on purpose, so no call can bypass billing.
 */
export const withPlatformSpeechBilling = (
  model: SpeechModelV4,
  run: Pick<PlatformRun, "billing" | "context">,
): SpeechModelV4 => {
  const guard = createPlatformCallGuard(run)
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    doGenerate: async (options) => {
      requireWithinLimit(
        options.text.length <= 4096 &&
          (options.instructions?.length ?? 0) <= 4096,
      )
      const abortSignal = boundedSignal(options.abortSignal)
      return await runPlatformCall(
        guard,
        abortSignal,
        () => model.doGenerate({ ...options, abortSignal }),
        (result) => ({
          usage: mediaTokenUsage(result.usage),
          providerOutcome: result.audio.length > 0 ? "completed" : "empty",
          ...responseEvidence(result.response),
        }),
      )
    },
  }
}

const durationMs = (seconds: unknown): number | undefined => {
  if (typeof seconds !== "number" || seconds < 0) {
    return
  }
  const milliseconds = Math.round(seconds * 1000)
  return Number.isSafeInteger(milliseconds) ? milliseconds : undefined
}

/** As `withPlatformSpeechBilling`, for a transcription model. */
export const withPlatformTranscriptionBilling = (
  model: TranscriptionModelV4,
  run: Pick<PlatformRun, "billing" | "context">,
): TranscriptionModelV4 => {
  const guard = createPlatformCallGuard(run)
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    doGenerate: async (options) => {
      requireWithinLimit(options.audio.length <= 25 * 1024 * 1024)
      const abortSignal = boundedSignal(options.abortSignal)
      return await runPlatformCall(
        guard,
        abortSignal,
        () => model.doGenerate({ ...options, abortSignal }),
        (result) => {
          const usage = mediaTokenUsage(result.usage)
          const reported =
            result.usage?.type === "duration" ? result.usage.seconds : undefined
          const providerMs = durationMs(reported)
          const fallbackMs = durationMs(result.durationInSeconds)
          if (
            providerMs !== undefined &&
            fallbackMs !== undefined &&
            providerMs !== fallbackMs
          ) {
            logger.warn(
              { model: model.modelId, providerMs, fallbackMs },
              "AI Platform transcription durations differ",
            )
          }
          const duration = providerMs ?? fallbackMs
          if (duration !== undefined) {
            usage.audioDurationMs = duration
          }
          return {
            usage,
            providerOutcome: "completed",
            ...responseEvidence(result.response),
          }
        },
      )
    },
  }
}

/**
 * The text-to-speech model of one AI Platform run. Throws `AiPlatformError`
 * as `resolvePlatformRun` does (`capabilityUnavailable` when the active
 * provider has no enabled text-to-speech model).
 */
export const createPlatformSpeechModel = async (props: {
  /** A queued video must never silently switch model or payer. */
  expected?: {
    ownerId: string
    tenantId: string
    provider: "openai"
    providerModelId: string
    free: boolean
  }
  workspaceId: string
  /** The model the step names; `""` = default. */
  modelId?: string
}): Promise<PlatformSpeechModel> => {
  const run = await resolvePlatformRun({
    ...props,
    step: { stepType: "aiTextToSpeech" },
  })
  const provider = platformProviderOf(run.grant)
  // OpenAI's speech adapter returns binary audio without token usage. A token
  // price would silently charge zero, so it requires an explicit call price.
  if (
    run.grant.provider === "openai" &&
    run.grant.models.find(({ model }) => model === run.modelId)?.pricing
      .type !== "perCall"
  ) {
    throw new AiPlatformError("capabilityUnavailable")
  }
  if (run.grant.provider !== "openai" || !("speech" in provider)) {
    throw new AiPlatformError("capabilityUnavailable")
  }
  const providerModelId = normalizeAIModelId(
    run.grant.provider,
    providerModelKey(run.grant.modelEntries, run.modelId),
  )
  const expected = props.expected
  if (
    expected &&
    (run.modelId !== props.modelId ||
      expected.provider !== run.grant.provider ||
      expected.providerModelId !== providerModelId ||
      expected.ownerId !== run.grant.ownerId ||
      expected.tenantId !== run.grant.tenantId ||
      expected.free !== run.grant.free)
  ) {
    throw new AiPlatformError("configurationChanged")
  }
  return {
    providerModelId,
    model: withPlatformSpeechBilling(provider.speech(providerModelId), run),
    modelId: run.modelId,
    provider: run.grant.provider,
  }
}

/**
 * The speech-to-text model of one AI Platform run. Throws `AiPlatformError`
 * as `resolvePlatformRun` does (`capabilityUnavailable` when the active
 * provider has no enabled speech-to-text model).
 */
export const createPlatformTranscriptionModel = async (props: {
  workspaceId: string
  /** The model the step names; `""` = default. */
  modelId?: string
}): Promise<PlatformTranscriptionModel> => {
  const run = await resolvePlatformRun({
    ...props,
    step: { stepType: "aiSpeechToText" },
  })
  const provider = platformProviderOf(run.grant)
  if (!("transcription" in provider)) {
    throw new AiPlatformError("capabilityUnavailable")
  }
  return {
    model: withPlatformTranscriptionBilling(
      provider.transcription(
        normalizeAIModelId(
          run.grant.provider,
          providerModelKey(run.grant.modelEntries, run.modelId),
        ),
      ),
      run,
    ),
    modelId: run.modelId,
    provider: run.grant.provider,
  }
}
