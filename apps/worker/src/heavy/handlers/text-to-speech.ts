import { aiTimeouts } from "@chatbotx.io/ai"
import { createPlatformSpeechModel } from "@chatbotx.io/ai/platform"
import { aiIntegrationService, getAIModel } from "@chatbotx.io/ai/server"
import type { AITextToSpeechSchema } from "@chatbotx.io/flow-config"
import { generateSpeech, NoSpeechGeneratedError, type SpeechModel } from "ai"
import { normalizeError } from "universal-error-normalizer"
import type { HeavyStepComputeProps } from "../../integration/handlers/flow-utils"
import { textToSpeechStorageService } from "../../integration/handlers/text-to-speech/storage"
import { logger } from "../../lib/logger"
import { ExpectedHeavyStepError } from "./errors"

function getExecutionId(
  metadataStepId: string | undefined,
  stepId: string,
): string {
  return metadataStepId ?? stepId
}

/**
 * The text-to-speech model and the model id it runs. AI Platform: only the
 * factory is called (no AI integration, no key read here); a refusal
 * (`AiPlatformError`) is thrown as is, and the heavy worker writes it to the
 * Error Log and never retries it.
 */
async function resolveSpeechModel(
  step: AITextToSpeechSchema,
  workspaceId: string,
): Promise<{ model: SpeechModel; modelId: string }> {
  if (step.provider === "aiPlatform") {
    const platform = await createPlatformSpeechModel({
      workspaceId,
      modelId: step.model,
    })
    return { model: platform.model, modelId: platform.providerModelId }
  }

  const aiConfig = await aiIntegrationService.findBy({
    workspaceId,
    provider: step.provider,
  })

  if (!aiConfig) {
    logger.warn(
      { workspaceId, provider: step.provider },
      "[ai-text-to-speech] AI configuration not found",
    )
    throw new ExpectedHeavyStepError("AI integration not found")
  }

  const openaiProvider = getAIModel(aiConfig, "openai")

  if (!("speech" in openaiProvider)) {
    throw new ExpectedHeavyStepError(
      `Provider ${step.provider} does not support text-to-speech`,
    )
  }

  return { model: openaiProvider.speech(step.model), modelId: step.model }
}

export async function textToSpeechOutput({
  conversation,
  metadata,
  step,
}: HeavyStepComputeProps<AITextToSpeechSchema>): Promise<string> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), aiTimeouts.aiTotal)

  try {
    const speech = await resolveSpeechModel(step, conversation.workspaceId)

    const result = await generateSpeech({
      maxRetries: 0,
      model: speech.model,
      text: step.message,
      voice: step.voiceType,
      abortSignal: controller.signal,
      instructions:
        speech.modelId === "gpt-4o-mini-tts"
          ? step.voiceTone || undefined
          : undefined,
    })

    const audioData =
      result.audio.uint8Array && result.audio.uint8Array.byteLength > 0
        ? result.audio.uint8Array
        : result.audio.base64

    if (!audioData) {
      throw new Error("[ai-text-to-speech] Empty audio payload from provider")
    }

    const audioOutput = await textToSpeechStorageService.saveAudio({
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      executionId: getExecutionId(metadata?.stepId, step.id),
      audioData,
      mediaType: result.audio.mediaType,
    })

    return audioOutput.publicUrl
  } catch (err) {
    if (err instanceof NoSpeechGeneratedError) {
      logger.error(
        {
          conversationId: conversation.id,
          err: normalizeError(err),
          model: step.model,
          provider: step.provider,
          workspaceId: conversation.workspaceId,
        },
        "[ai-text-to-speech] No speech generated",
      )
    }
    throw err
  } finally {
    clearTimeout(timeoutId)
  }
}
