import {
  aiProviders,
  aiTimeouts,
  contentRejectionOf,
  modelFailureFacts,
} from "@chatbotx.io/ai"
import { createPlatformImageModel } from "@chatbotx.io/ai/platform"
import {
  asProviderFailure,
  type PostImageAspect,
  styleDirectionOf,
  writeImagePrompt,
} from "@chatbotx.io/ai/post-studio"
import { toProviderFailure } from "@chatbotx.io/ai/post-writer"
import { aiIntegrationService } from "@chatbotx.io/ai/server"
import {
  AI_DAILY_LIMIT_CODE,
  EMPTY_PAGE_PROFILE_DATA,
  resolvePostAiImageModel,
  runGuardedAiCall,
  studioProfileOf,
} from "@chatbotx.io/business"
import { resolvePostLanguage } from "@chatbotx.io/utils/post-language"
import type { PostImageStyle } from "@chatbotx.io/utils/post-studio-catalog"
import sharp from "sharp"
import { encodeChannelSafeImage } from "../heavy/handlers/channel-safe-image"
import { logger } from "../lib/logger"
import { generateAiImage } from "../shared/ai-image"
import {
  codeOf,
  guardKeyOf,
  isAiUnavailable,
  isWaitingCode,
  resolveCountedWriteModel,
} from "./guarded-model"

/** No AI that can draw is connected (or the build cannot use it): the job ends with this code. */
const IMAGE_MODEL_UNAVAILABLE = "imageModelUnavailable"

/** The post text cut to this many characters when it is the subject of the fallback prompt (no writing AI). */
const FALLBACK_PROMPT_TEXT_CHARS = 300
/** What is no picture subject: links, hashtags and the `[GIÁ]`-style gaps of a post. */
const NOT_A_SUBJECT = /https?:\/\/\S+|#[\p{L}\p{N}_]+|\[[^\]]*\]/gu

/** The code a media job ends with when the image AI refused the prompt or the picture on safety grounds. */
const CONTENT_REJECTED = "contentRejected"

type DrawResult =
  | { bytes: Buffer; mimeType: string }
  | {
      errorCode: string
      /** The provider's own safety categories, comma separated, for `contentRejected` when it named any. */
      errorDetail?: string
    }

/** What a provider is asked for, and the crop that gives the exact shape when it has no native size for it. */
type ImageShape = {
  aspectRatio?: `${number}:${number}`
  /** Centre-crop the answer to this size (a provider with no size of this shape). */
  crop?: { height: number; width: number }
  size?: `${number}x${number}`
}

const SQUARE_SIZE = "1024x1024"
/** The tallest size OpenAI and Muse draw; 4:5 and 9:16 are cropped out of it. */
const PORTRAIT_SIZE = "1024x1536"
const CROPS: Record<PostImageAspect, ImageShape["crop"]> = {
  "1:1": undefined,
  // Instagram's feed refuses an image taller than 4:5, so 2:3 is never kept.
  "4:5": { height: 1280, width: 1024 },
  "9:16": { height: 1536, width: 864 },
}

/** Gemini takes the aspect ratio itself; OpenAI and Muse take a size. */
const shapeFor = (provider: string, aspect: PostImageAspect): ImageShape => {
  if (provider === aiProviders.enum.gemini) {
    return { aspectRatio: aspect }
  }
  return aspect === "1:1"
    ? { size: SQUARE_SIZE }
    : { crop: CROPS[aspect], size: PORTRAIT_SIZE }
}

const JPEG_MIME_TYPE = "image/jpeg"

/**
 * The picture as every channel's feed can publish it: always JPEG (Instagram
 * accepts nothing else; OpenAI answers PNG), cut (centred, never stretched) to
 * exactly `crop` when there is one, with any transparency flattened onto
 * white. A JPEG that needs no cut is kept as it is.
 */
const toPostImage = async (
  image: { buffer: Buffer; contentType: string },
  crop: ImageShape["crop"],
) => {
  if (!crop && image.contentType === JPEG_MIME_TYPE) {
    return image
  }
  const pipeline = sharp(image.buffer).flatten({ background: "#ffffff" })
  return await encodeChannelSafeImage(
    crop ? pipeline.resize({ ...crop, fit: "cover" }) : pipeline,
    false,
  )
}

/** The code of a writing call that answered nothing usable. */
const EMPTY_OUTPUT_CODE = "emptyOutput"

/**
 * The post text itself stands in for the prompt when the writer is not
 * connected, answered nothing usable, or the guard refused it before any call
 * (its per-minute or per-day limit, another call in flight): a carousel or a
 * video must not lose the pictures it already paid for over a missing prompt.
 */
const isWritingAiMissing = (error: unknown): boolean => {
  const code = codeOf(error)
  return (
    isAiUnavailable(error) ||
    code === EMPTY_OUTPUT_CODE ||
    code === AI_DAILY_LIMIT_CODE ||
    isWaitingCode(code)
  )
}

/**
 * How the media job ends: a safety refusal of the image AI has its own code
 * (and the provider's categories) because only the seller can fix it; any
 * other failure keeps the code it carries, else the provider failure's.
 */
const failureOf = (
  error: unknown,
): Extract<DrawResult, { errorCode: string }> => {
  const rejection = contentRejectionOf(error)
  if (rejection) {
    return {
      errorCode: CONTENT_REJECTED,
      ...(rejection.categories.length > 0
        ? { errorDetail: rejection.categories.join(", ") }
        : {}),
    }
  }
  return { errorCode: codeOf(error) ?? toProviderFailure(error) }
}

/**
 * The prompt when no writing AI is available: the chosen style and the
 * seller's hints, and the post's words only as a short subject (no links,
 * hashtags or gaps).
 */
const fallbackPrompt = (props: {
  direction?: string
  now: Date
  style?: PostImageStyle
  text: string
}): string => {
  const subject = props.text
    .replace(NOT_A_SUBJECT, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, FALLBACK_PROMPT_TEXT_CHARS)
  return [
    "A clean, appealing picture for a social media post.",
    subject && `Its subject, as the post says it: "${subject}".`,
    props.style && styleDirectionOf(props.style),
    props.style === "seasonal" &&
      `Today is ${props.now.toISOString().slice(0, 10)}.`,
    props.direction?.trim() && `The seller's hints: ${props.direction.trim()}.`,
    "No text, no letters, no logo, no brand name, no watermark in the image.",
  ]
    .filter(Boolean)
    .join(" ")
}

/**
 * The prompt is written by the workspace's Posts AI through the guard, so its
 * per-minute and per-day limits count this call too; past them the fallback
 * prompt is used (nothing was paid for the writer).
 */
async function writePrompt(props: {
  aspect: PostImageAspect
  direction?: string
  language?: string
  publishDestinationId?: string
  signal: AbortSignal
  style?: PostImageStyle
  text: string
  workspaceId: string
}): Promise<string> {
  const request = {
    aspect: props.aspect,
    direction: props.direction ?? null,
    // Only when sent, so a call without one keeps the key it always had.
    ...(props.language ? { language: props.language } : {}),
    publishDestinationId: props.publishDestinationId ?? null,
    style: props.style ?? null,
    text: props.text,
  }
  const idempotencyKey = guardKeyOf(`imagePrompt:${props.workspaceId}`, request)
  // Not part of the key: a replay of the same request keeps its earlier answer.
  const now = new Date()
  try {
    const { prompt } = await runGuardedAiCall({
      actorId: idempotencyKey,
      deadlineSeconds: aiTimeouts.aiTotal / 1000,
      idempotencyKey,
      prepare: async (context) => ({
        model: await resolveCountedWriteModel(props.workspaceId, context.paid),
        profile: props.publishDestinationId
          ? await studioProfileOf({
              publishDestinationId: props.publishDestinationId,
              workspaceId: props.workspaceId,
            })
          : EMPTY_PAGE_PROFILE_DATA,
      }),
      produce: ({ model, profile }, signal) =>
        asProviderFailure(() =>
          writeImagePrompt({
            aspect: props.aspect,
            direction: props.direction,
            language: resolvePostLanguage({
              explicit: props.language,
              profile,
            }),
            model,
            now,
            postText: props.text,
            profile,
            signal,
            style: props.style,
          }),
        ),
      request,
      requestSignal: props.signal,
      workspaceId: props.workspaceId,
    })
    return prompt
  } catch (error) {
    if (!isWritingAiMissing(error)) {
      throw error
    }
    return fallbackPrompt({ ...props, now })
  }
}

/**
 * One picture for a post: the workspace's image AI draws it from `prompt`, or
 * from one written out of the post `text`. The only place the post-studio jobs
 * (an image job, a video scene with no picture) call an image model.
 * Returns an `errorCode` for an expected failure (no image AI, a provider
 * failure) so the caller can settle its job; a lost claim (`signal` aborted)
 * throws.
 */
export async function drawPostImage(props: {
  aspect: PostImageAspect
  /** Extra hints for the prompt writer; ignored when `prompt` is set (the seller's own prompt wins). */
  direction?: string
  /** The post's language (a BCP-47 code); omitted: the page's, else the post text's. */
  language?: string
  prompt?: string
  /** The destination whose page profile the prompt is written from; none for the public `createMedia`. */
  publishDestinationId?: string
  signal: AbortSignal
  /** The look the seller picked; also applied to a `prompt` they wrote themselves. */
  style?: PostImageStyle
  text: string
  workspaceId: string
}): Promise<DrawResult> {
  const image = await resolvePostAiImageModel({
    workspaceId: props.workspaceId,
  })
  const integration =
    image && image.provider !== "aiPlatform"
      ? await aiIntegrationService.findBy({
          provider: image.provider,
          workspaceId: props.workspaceId,
        })
      : null
  if (!image) {
    return { errorCode: IMAGE_MODEL_UNAVAILABLE }
  }
  const signal = AbortSignal.any([
    props.signal,
    AbortSignal.timeout(aiTimeouts.aiTotal),
  ])
  try {
    const platform =
      image.provider === "aiPlatform"
        ? await createPlatformImageModel({
            workspaceId: props.workspaceId,
            step: { stepType: "aiGenerateImage" },
            modelId: image.modelId,
          })
        : null
    if (platform && platform.modelId !== image.modelId) {
      return { errorCode: IMAGE_MODEL_UNAVAILABLE }
    }
    const source = integration
      ? { integration, modelId: image.modelId, provider: image.provider }
      : platform
    if (!source) {
      return { errorCode: IMAGE_MODEL_UNAVAILABLE }
    }
    const ownPrompt = props.prompt?.trim()
    const prompt = ownPrompt
      ? [ownPrompt, props.style ? styleDirectionOf(props.style) : ""]
          .filter(Boolean)
          .join(" ")
      : await writePrompt({ ...props, signal })
    const { crop, ...shape } = shapeFor(
      platform?.provider ?? image.provider,
      props.aspect,
    )
    const drawn = await generateAiImage({
      abortSignal: signal,
      ...source,
      prompt,
      ...shape,
    })
    const { buffer, contentType } = await toPostImage(drawn, crop)
    return { bytes: buffer, mimeType: contentType }
  } catch (error) {
    if (props.signal.aborted) {
      throw error
    }
    logger.warn(
      {
        // Never the SDK error itself: it carries the whole prompt.
        ...modelFailureFacts(error),
        workspaceId: props.workspaceId,
      },
      "post image: the image AI did not draw",
    )
    return failureOf(error)
  }
}
