import { aiProviders, aiTimeouts } from "@chatbotx.io/ai"
import { createPlatformImageModel } from "@chatbotx.io/ai/platform"
import { aiIntegrationService } from "@chatbotx.io/ai/server"
import { resolveTenantSettings } from "@chatbotx.io/business"
import { getPublicFileUrl } from "@chatbotx.io/business/utils"
import {
  type AIGenerateImageSchema,
  getAIGeneratedImagePath,
  IMAGE_AUTO_VALUE,
  IMAGE_DEFAULT_EXTENSION,
} from "@chatbotx.io/flow-config"
import { env } from "../../env"
import type { HeavyStepComputeProps } from "../../integration/handlers/flow-utils"
import { getIntegrationContext } from "../../integration/utils/contact"
import { logger } from "../../lib/logger"
import { generateAiImage } from "../../shared/ai-image"
import { ExpectedHeavyStepError } from "./errors"
import { getOpenAIImageQuality, getPlatformImageSize } from "./image-options"

type DrawImageProps = Pick<
  Parameters<typeof generateAiImage>[0],
  "abortSignal" | "prompt"
>

/**
 * The image drawn on the AI Platform: only the factory is called (no AI
 * integration, no key read here). A refusal (`AiPlatformError`: no credits,
 * turned off, the active provider draws no images) is thrown as is: the heavy
 * worker writes it to the Error Log and never retries it.
 */
async function drawWithAiPlatform(
  step: AIGenerateImageSchema,
  workspaceId: string,
  props: DrawImageProps,
) {
  const platform = await createPlatformImageModel({
    workspaceId,
    step: { stepType: "aiGenerateImage" },
    modelId: step.model,
  })
  return await generateAiImage({
    ...props,
    ...getPlatformImageSize(platform.provider, step.size),
    model: platform.model,
    providerOptions:
      platform.provider === "openai" && step.quality !== "auto"
        ? {
            openai: {
              quality: getOpenAIImageQuality(
                platform.providerModelId,
                step.quality,
              ),
            },
          }
        : undefined,
  })
}

/** The image drawn with the workspace's own AI integration. */
async function drawWithIntegration(
  step: AIGenerateImageSchema & {
    provider: Exclude<AIGenerateImageSchema["provider"], "aiPlatform">
  },
  workspaceId: string,
  props: DrawImageProps,
) {
  const aiConfig = await aiIntegrationService.findBy({
    workspaceId,
    provider: step.provider,
  })

  if (!aiConfig) {
    throw new ExpectedHeavyStepError("AI integration not found")
  }

  const modelId = step.model

  // Muse takes `size` only as an aspect-ratio hint and rejects
  // `quality`/`aspect_ratio`, so it shares the OpenAI size path only.
  const size =
    (step.provider === aiProviders.enum.openai ||
      step.provider === aiProviders.enum.muse) &&
    step.size !== IMAGE_AUTO_VALUE
      ? (step.size as `${number}x${number}`)
      : undefined

  const aspectRatio =
    step.provider === aiProviders.enum.gemini && step.size !== IMAGE_AUTO_VALUE
      ? (step.size as `${number}:${number}`)
      : undefined

  const providerOptions =
    step.provider === aiProviders.enum.openai && step.quality !== "auto"
      ? {
          openai: {
            quality: getOpenAIImageQuality(modelId, step.quality),
          },
        }
      : undefined

  return await generateAiImage({
    ...props,
    aspectRatio,
    integration: aiConfig,
    modelId,
    provider: step.provider,
    providerOptions,
    size,
  })
}

const ALLOWED_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif"])

export async function generateImageOutput({
  conversation,
  contactInbox,
  metadata,
  step,
}: HeavyStepComputeProps<AIGenerateImageSchema>): Promise<string> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), aiTimeouts.aiTotal)

  try {
    const ctx = await getIntegrationContext({
      workspaceId: conversation.workspaceId,
      contactId: conversation.contactId,
      contactInbox,
    })

    if (!ctx) {
      logger.warn(
        {
          workspaceId: conversation.workspaceId,
          conversationId: conversation.id,
        },
        "[ai-generate-image] Integration context not found, skipping",
      )
      throw new ExpectedHeavyStepError("Integration context not found")
    }

    const drawProps: DrawImageProps = {
      abortSignal: controller.signal,
      prompt: step.prompt,
    }
    const { buffer, contentType } =
      step.provider === "aiPlatform"
        ? await drawWithAiPlatform(step, conversation.workspaceId, drawProps)
        : await drawWithIntegration(
            { ...step, provider: step.provider },
            conversation.workspaceId,
            drawProps,
          )

    if (buffer.length > env.HEAVY_MAX_IMAGE_BYTES) {
      throw new ExpectedHeavyStepError(
        `[ai-generate-image] Image too large: ${buffer.length} bytes`,
      )
    }

    const rawExt = contentType.split("/")[1]?.split(";")[0]?.trim() ?? ""
    const extension = ALLOWED_EXTENSIONS.has(rawExt)
      ? rawExt
      : IMAGE_DEFAULT_EXTENSION

    const executionId = metadata?.stepId ?? step.id
    const fileName = `${executionId}.${extension}`
    const storagePath = getAIGeneratedImagePath({
      storagePrefix: ctx.storagePrefix,
      fileName,
      conversationId: conversation.id,
    })

    await ctx.uploader.putObject(storagePath, buffer, {
      ContentType: contentType,
    })

    const { storageUrl } = await resolveTenantSettings({
      workspaceId: conversation.workspaceId,
    })

    return getPublicFileUrl(storagePath, storageUrl)
  } finally {
    clearTimeout(timeoutId)
  }
}
