import { aiProviders, aiTimeouts } from "@chatbotx.io/ai"
import {
  aiIntegrationService,
  createAIImageModelInstance,
} from "@chatbotx.io/ai/server"
import { resolveTenantSettings } from "@chatbotx.io/business"
import { getPublicFileUrl } from "@chatbotx.io/business/utils"
import {
  type AIGenerateImageSchema,
  getAIGeneratedImagePath,
  IMAGE_AUTO_VALUE,
  IMAGE_BASE64_ENCODING,
  IMAGE_DEFAULT_EXTENSION,
  IMAGE_DEFAULT_MIME_TYPE,
} from "@chatbotx.io/flow-config"
import { generateImage } from "ai"
import { env } from "../../env"
import type { HeavyStepComputeProps } from "../../integration/handlers/flow-utils"
import { getIntegrationContext } from "../../integration/utils/contact"
import { logger } from "../../lib/logger"
import { toChannelSafeImage } from "./channel-safe-image"
import { ExpectedHeavyStepError } from "./errors"
import { getOpenAIImageQuality } from "./image-options"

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
    const aiConfig = await aiIntegrationService.findBy({
      workspaceId: conversation.workspaceId,
      provider: step.provider,
    })

    if (!aiConfig) {
      throw new ExpectedHeavyStepError("AI integration not found")
    }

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

    let rawBuffer: Buffer | null = null
    const modelId = step.model
    const model = createAIImageModelInstance({
      model: aiConfig,
      provider: step.provider,
      modelId,
      capability: "imageGenerate",
    })

    // Muse takes `size` only as an aspect-ratio hint and rejects
    // `quality`/`aspect_ratio`, so it shares the OpenAI size path only.
    const size =
      (step.provider === aiProviders.enum.openai ||
        step.provider === aiProviders.enum.muse) &&
      step.size !== IMAGE_AUTO_VALUE
        ? (step.size as `${number}x${number}`)
        : undefined

    const aspectRatio =
      step.provider === aiProviders.enum.gemini &&
      step.size !== IMAGE_AUTO_VALUE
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

    const { image } = await generateImage({
      model,
      prompt: step.prompt,
      size,
      aspectRatio,
      providerOptions,
      abortSignal: controller.signal,
    })

    if (image.uint8Array && image.uint8Array.byteLength > 0) {
      rawBuffer = Buffer.from(image.uint8Array)
    } else if (image.base64) {
      rawBuffer = Buffer.from(image.base64, IMAGE_BASE64_ENCODING)
    }

    if (!rawBuffer || rawBuffer.length === 0) {
      throw new Error("[ai-generate-image] Empty image payload from provider")
    }

    const { buffer, contentType } = await toChannelSafeImage({
      buffer: rawBuffer,
      contentType: image.mediaType || IMAGE_DEFAULT_MIME_TYPE,
    })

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
