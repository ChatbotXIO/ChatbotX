import { createAIImageModelInstance } from "@chatbotx.io/ai/server"
import {
  IMAGE_BASE64_ENCODING,
  IMAGE_DEFAULT_MIME_TYPE,
} from "@chatbotx.io/flow-config"
import { generateImage, type ImageModel } from "ai"
import {
  type ChannelSafeImage,
  toChannelSafeImage,
} from "../heavy/handlers/channel-safe-image"

type ImageModelProps = Parameters<typeof createAIImageModelInstance>[0]

/**
 * Where the image model comes from: a workspace's own AI integration (built
 * here), or a model the caller already built (the AI Platform's, wrapped with
 * its credit middleware).
 */
type ImageModelSource =
  | {
      integration: ImageModelProps["model"]
      modelId: string
      provider: string
    }
  | { model: ImageModel }

/** The provider answered, but with no picture. */
class EmptyImagePayloadError extends Error {
  constructor() {
    super("[ai-generate-image] Empty image payload from provider")
    this.name = "EmptyImagePayloadError"
  }
}

/**
 * One image from an image model, as bytes a channel can re-send (WebP becomes
 * JPEG). The flow step and the posts' image job both draw through this; each
 * decides its own size limits and where the bytes go.
 * Every picture is billed, and a timeout or a 5xx may already have been: the
 * SDK never repeats the call (`maxRetries: 0`). The callers' own job retries
 * decide (the flow step's heavy job tries once more after 30 s; a Posts AI job
 * never repeats paid work).
 */
export async function generateAiImage(
  props: {
    abortSignal: AbortSignal
    aspectRatio?: `${number}:${number}`
    prompt: string
    providerOptions?: Parameters<typeof generateImage>[0]["providerOptions"]
    size?: `${number}x${number}`
  } & ImageModelSource,
): Promise<ChannelSafeImage> {
  const model =
    "model" in props
      ? props.model
      : createAIImageModelInstance({
          model: props.integration,
          modelId: props.modelId,
          provider: props.provider,
        })
  const { image } = await generateImage({
    abortSignal: props.abortSignal,
    aspectRatio: props.aspectRatio,
    maxRetries: 0,
    model,
    prompt: props.prompt,
    providerOptions: props.providerOptions,
    size: props.size,
  })

  let rawBuffer: Buffer | null = null
  if (image.uint8Array && image.uint8Array.byteLength > 0) {
    rawBuffer = Buffer.from(image.uint8Array)
  } else if (image.base64) {
    rawBuffer = Buffer.from(image.base64, IMAGE_BASE64_ENCODING)
  }
  if (!rawBuffer || rawBuffer.length === 0) {
    throw new EmptyImagePayloadError()
  }
  return await toChannelSafeImage({
    buffer: rawBuffer,
    contentType: image.mediaType || IMAGE_DEFAULT_MIME_TYPE,
  })
}
