import {
  aiTimeouts,
  isBillingError,
  isInvalidApiKeyError,
} from "@chatbotx.io/ai"
import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { isAiPlatformModelConfig } from "@chatbotx.io/database/partials"
import { uploader } from "@chatbotx.io/filesystem"
import type { HeavyJobAnalyzeImage } from "@chatbotx.io/worker-config"
import { generateText } from "ai"
import { UnrecoverableError } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { env } from "../../env"
import { autoReplyModels } from "../../lib/ai/auto-reply-models"
import { createReplyModel, getProviderName } from "../../lib/ai/reply-model"
import { logger } from "../../lib/logger"
import { recordHeavyAIStepProviderError } from "./provider-error"

const IMAGE_READER_MAX_OUTPUT_TOKENS = 800

async function assertImageWithinLimit(data: HeavyJobAnalyzeImage["data"]) {
  if (data.sizeBytes > env.HEAVY_MAX_IMAGE_BYTES) {
    throw new UnrecoverableError("Image is too large for image reader")
  }

  try {
    const head = await uploader.headObject(data.originPath)
    if (
      head.ContentLength != null &&
      head.ContentLength > env.HEAVY_MAX_IMAGE_BYTES
    ) {
      throw new UnrecoverableError("Image is too large for image reader")
    }
  } catch (err) {
    if (err instanceof UnrecoverableError) {
      throw err
    }
    logger.warn(
      {
        err: normalizeError(err),
        originPath: data.originPath,
        workspaceId: data.workspaceId,
      },
      "[image-reader] headObject failed, falling back to byte check",
    )
  }
}

// The image tool already falls back when it receives an empty analysis.
async function unavailable(data: HeavyJobAnalyzeImage["data"], error: Error) {
  await recordHeavyAIStepProviderError({
    provider: getProviderName(data.providerInfo),
    workspaceId: data.workspaceId,
    error,
  })
  return { analysis: "" }
}

export async function analyzeImage(data: HeavyJobAnalyzeImage["data"]) {
  await assertImageWithinLimit(data)

  const image = await uploader.getObject(data.originPath)
  if (image.byteLength > env.HEAVY_MAX_IMAGE_BYTES) {
    throw new UnrecoverableError("Image is too large for image reader")
  }

  if (
    isAiPlatformModelConfig(data.providerInfo) &&
    !(await autoReplyModels(data.workspaceId, [data.providerInfo])).length
  ) {
    return unavailable(data, new Error("AI Platform auto reply is disabled"))
  }
  const modelConfig = await createReplyModel({
    providerInfo: data.providerInfo,
    workspaceId: data.workspaceId,
    platformStep: { stepType: "aiAnalyzeImage" },
  })
  if (!modelConfig) {
    return unavailable(data, new Error("Image reader model is not available"))
  }

  try {
    const result = await generateText({
      maxRetries: 0,
      model: modelConfig.model,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: data.prompt,
            },
            {
              type: "file",
              data: image,
              mediaType: data.mimeType,
            },
          ],
        },
      ],
      maxOutputTokens: IMAGE_READER_MAX_OUTPUT_TOKENS,
      temperature: 0.2,
      timeout: {
        totalMs: aiTimeouts.aiStep,
        stepMs: aiTimeouts.aiStep,
      },
    })
    return { analysis: result.text.trim() }
  } catch (error) {
    if (isAiPlatformError(error)) {
      return unavailable(data, error)
    }
    if (isBillingError(error)) {
      return unavailable(
        data,
        new Error("AI provider credit or spending limit reached"),
      )
    }
    if (isInvalidApiKeyError(error)) {
      return unavailable(data, new Error("AI provider rejected the API key"))
    }
    throw error
  }
}
