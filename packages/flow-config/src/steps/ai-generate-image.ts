import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

import { zodFieldReference } from "../field-reference"
import {
  errorStateDefaultFn,
  errorStateSchema,
  successStateDefaultFn,
  successStateSchema,
} from "../states"
import { stepTypes } from "./step-action"

export const aiGenerateImageQuality = z.enum(["auto", "hd", "md", "ld"])
export type AIGenerateImageQualityType = z.infer<typeof aiGenerateImageQuality>

export const imageAspectRatio = z.enum([
  "auto",
  "1:1",
  "4:3",
  "3:4",
  "16:9",
  "9:16",
])
export type ImageAspectRatioType = z.infer<typeof imageAspectRatio>

export const IMAGE_AUTO_VALUE = imageAspectRatio.enum.auto

export const IMAGE_BASE64_ENCODING = "base64" as const

export const IMAGE_DEFAULT_EXTENSION = "png" as const

export const IMAGE_DEFAULT_MIME_TYPE = "image/png" as const

export const defaultModels = {
  openai: "gpt-image-2",
  gemini: "gemini-3.1-flash-image",
  muse: "muse-image-1.0",
} as const

export const aiGenerateImageProvider = z.enum(["openai", "gemini", "muse"])
export type AIGenerateImageProvider = z.infer<typeof aiGenerateImageProvider>
export const aiGenerateImageProviderSchema = z.enum([
  ...aiGenerateImageProvider.options,
  "aiPlatform",
])
export type AIGenerateImageStepProvider = z.infer<
  typeof aiGenerateImageProviderSchema
>

/**
 * Sizes an AI Platform image step can ask for. The step runs on whichever
 * provider the platform has active (OpenAI or Gemini, switchable by the
 * admin), so it stores an aspect ratio both can honour; the worker maps it
 * to the active provider (OpenAI `1024x1024` / `1536x1024` / `1024x1536`,
 * Gemini the ratio itself).
 */
export const aiPlatformImageSize = z.enum(["auto", "1:1", "3:2", "2:3"])
export type AIPlatformImageSize = z.infer<typeof aiPlatformImageSize>

const AI_PLATFORM_PROVIDER_DESCRIPTION =
  'AI provider. "aiPlatform" runs on the workspace\'s AI Platform (paid with AI credits; enable it with aiPlatform.update).'
const AI_PLATFORM_MODEL_DESCRIPTION =
  'Model id. Required, except with provider "aiPlatform", where "" means the default model.'
const AI_PLATFORM_SIZE_DESCRIPTION =
  'Image size. With provider "aiPlatform": one of auto, 1:1, 3:2, 2:3.'

/**
 * The AI Platform rules shared by the image steps: an empty model means the
 * default model, and the size is one of `aiPlatformImageSize`.
 */
export const refineAIPlatformImageStep = (
  value: { provider: string; model: string; size: string },
  ctx: z.RefinementCtx,
): void => {
  if (value.provider !== "aiPlatform") {
    if (!value.model.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["model"],
        message: "Model is required",
      })
    }
    return
  }
  if (!aiPlatformImageSize.safeParse(value.size).success) {
    ctx.addIssue({
      code: "custom",
      path: ["size"],
      message: `AI Platform image size must be one of: ${aiPlatformImageSize.options.join(", ")}`,
    })
  }
}

export const aiGenerateImageSchema = z
  .object({
    id: zodBigintAsString().describe(
      "Step id (numeric string), unique within the flow.",
    ),
    stepType: z
      .literal(stepTypes.enum.aiGenerateImage)
      .describe('Step type discriminator: "aiGenerateImage".'),
    provider: aiGenerateImageProviderSchema.describe(
      AI_PLATFORM_PROVIDER_DESCRIPTION,
    ),
    model: z.string().trim().describe(AI_PLATFORM_MODEL_DESCRIPTION),
    prompt: z.string().trim().min(1),
    quality: aiGenerateImageQuality,
    size: z.string().trim().min(1).describe(AI_PLATFORM_SIZE_DESCRIPTION),
    outputFieldId: zodFieldReference(),
    states: z.tuple([successStateSchema, errorStateSchema]).optional(),
  })
  .superRefine(refineAIPlatformImageStep)

export type AIGenerateImageSchema = z.infer<typeof aiGenerateImageSchema>

export type GetAIGeneratedImagePathProps = {
  storagePrefix: string
  fileName: string
  conversationId: string
}

export const getAIGeneratedImagePath = ({
  storagePrefix,
  fileName,
  conversationId,
}: GetAIGeneratedImagePathProps): string =>
  `${storagePrefix}/conversations/${conversationId}/${fileName}`

export const aiGenerateImageDefaultFn = (
  props: Partial<AIGenerateImageSchema> = {},
): AIGenerateImageSchema => {
  const provider = props.provider ?? "openai"
  const model: string =
    props.model ?? (provider === "aiPlatform" ? "" : defaultModels[provider])

  return {
    id: createId(),
    provider,
    model,
    prompt: "",
    size: imageAspectRatio.enum.auto,
    quality: aiGenerateImageQuality.enum.auto,
    outputFieldId: "",
    ...props,
    stepType: stepTypes.enum.aiGenerateImage,
    states: [successStateDefaultFn(), errorStateDefaultFn()],
  }
}
