import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

import { zodFieldReference } from "../field-reference"
import {
  errorStateDefaultFn,
  errorStateSchema,
  successStateDefaultFn,
  successStateSchema,
} from "../states"
import { refineAIPlatformImageStep } from "./ai-generate-image"
import { stepTypes } from "./step-action"

export const AI_EDIT_IMAGE_DEFAULT_OPENAI_MODEL = "gpt-image-2" as const
export const AI_EDIT_IMAGE_DEFAULT_GEMINI_MODEL =
  "gemini-3.1-flash-image" as const
export const AI_EDIT_IMAGE_DEFAULT_MUSE_MODEL = "muse-image-1.0" as const

export const AI_EDIT_IMAGE_DEFAULT_OPENAI_SIZE = "1024x1024" as const
export const AI_EDIT_IMAGE_DEFAULT_GEMINI_SIZE = "1:1" as const
// Muse keeps the input image's aspect ratio when no size is sent.
export const AI_EDIT_IMAGE_DEFAULT_MUSE_SIZE = "auto" as const

export const AI_EDIT_IMAGE_DEFAULT_OPENAI_QUALITY = "low" as const
export const AI_EDIT_IMAGE_DEFAULT_GEMINI_QUALITY = "auto" as const
// Muse rejects a `quality` parameter; the worker never sends it.
export const AI_EDIT_IMAGE_DEFAULT_MUSE_QUALITY = "auto" as const

export const aiEditImageProvider = z.enum(["openai", "gemini", "muse"])
export type AIEditImageProvider = z.infer<typeof aiEditImageProvider>
export const aiEditImageProviderSchema = z.enum([
  ...aiEditImageProvider.options,
  "aiPlatform",
])
export type AIEditImageStepProvider = z.infer<typeof aiEditImageProviderSchema>

// Keep legacy UI values for existing flows, but normalize them to the
// provider's quality values before sending a request.
export const aiEditImageQuality = z.enum([
  "auto",
  "low",
  "medium",
  "high",
  "ld",
  "md",
  "hd",
])
export type AIEditImageQuality = z.infer<typeof aiEditImageQuality>

export const aiEditImageDefaultModels: Record<AIEditImageStepProvider, string> =
  {
    openai: AI_EDIT_IMAGE_DEFAULT_OPENAI_MODEL,
    gemini: AI_EDIT_IMAGE_DEFAULT_GEMINI_MODEL,
    muse: AI_EDIT_IMAGE_DEFAULT_MUSE_MODEL,
    // "" = the AI Platform's default image-edit model.
    aiPlatform: "",
  }

export const aiEditImageDefaultSizes: Record<AIEditImageStepProvider, string> =
  {
    openai: AI_EDIT_IMAGE_DEFAULT_OPENAI_SIZE,
    gemini: AI_EDIT_IMAGE_DEFAULT_GEMINI_SIZE,
    muse: AI_EDIT_IMAGE_DEFAULT_MUSE_SIZE,
    // Keeps the input image's aspect ratio.
    aiPlatform: "auto",
  }

export const aiEditImageDefaultQualities: Record<
  AIEditImageStepProvider,
  AIEditImageQuality
> = {
  openai: AI_EDIT_IMAGE_DEFAULT_OPENAI_QUALITY,
  gemini: AI_EDIT_IMAGE_DEFAULT_GEMINI_QUALITY,
  muse: AI_EDIT_IMAGE_DEFAULT_MUSE_QUALITY,
  // Only OpenAI reads a quality; the low default keeps a run's cost down.
  aiPlatform: AI_EDIT_IMAGE_DEFAULT_OPENAI_QUALITY,
}

export const aiEditImageSchema = z
  .object({
    id: zodBigintAsString().describe(
      "Step id (numeric string), unique within the flow.",
    ),
    stepType: z
      .literal(stepTypes.enum.aiEditImage)
      .describe('Step type discriminator: "aiEditImage".'),
    provider: aiEditImageProviderSchema.describe(
      'AI provider. "aiPlatform" runs on the workspace\'s AI Platform (paid with AI credits; enable it with aiPlatform.update).',
    ),
    model: z
      .string()
      .trim()
      .describe(
        'Model id. Required, except with provider "aiPlatform", where "" means the default model.',
      ),
    inputFieldId: z.string().trim().min(1),
    prompt: z.string().trim().min(1),
    size: z
      .string()
      .trim()
      .min(1)
      .describe(
        'Image size. With provider "aiPlatform": one of auto, 1:1, 3:2, 2:3.',
      ),
    quality: aiEditImageQuality,
    outputFieldId: zodFieldReference(),
    states: z.tuple([successStateSchema, errorStateSchema]).optional(),
  })
  .superRefine(refineAIPlatformImageStep)

export type AIEditImageSchema = z.infer<typeof aiEditImageSchema>

export const aiEditImageDefaultFn = (
  props: Partial<AIEditImageSchema> = {},
): AIEditImageSchema => {
  const provider = props.provider ?? "openai"

  return {
    id: createId(),
    provider,
    model: props.model ?? aiEditImageDefaultModels[provider],
    inputFieldId: "",
    prompt: "",
    size: props.size ?? aiEditImageDefaultSizes[provider],
    quality: props.quality ?? aiEditImageDefaultQualities[provider],
    outputFieldId: "",
    ...props,
    stepType: stepTypes.enum.aiEditImage,
    states: [successStateDefaultFn(), errorStateDefaultFn()],
  }
}
