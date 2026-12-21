import {
  hasRealTransparency,
  optimizeImageForStorage,
  readDisplayedImageSize,
} from "@chatbotx.io/utils/image-optimize"
import { decideImage, IMAGE_MAX_BYTES, IMAGE_MAX_SIZE } from "./rules"

/**
 * JPEG qualities tried in turn until the file fits 4 MB. The first is high
 * because the networks compress the picture once more.
 */
const QUALITY_STEPS = [90, 80, 70, 55] as const

export type NormalizeImageResult =
  | { action: "refuse" }
  | {
      action: "keep"
      height: number
      width: number
    }
  | {
      action: "converted"
      bytes: Buffer
      height: number
      mimeType: string
      width: number
    }

/**
 * Decides and re-encodes one image: at most 1440 x 1920, JPEG at most 4 MB
 * (PNG only for real transparency within 1 MB). A file that cannot be read is
 * refused; one that cannot be improved (an animation) is kept as it is.
 */
export async function normalizeImageBytes(props: {
  bytes: Buffer
  mimeType: string
}): Promise<NormalizeImageResult> {
  // The networks measure the picture as it is shown, not as it is stored.
  const dimensions = await readDisplayedImageSize(props.bytes)
  if (!(dimensions?.width && dimensions.height)) {
    return { action: "refuse" }
  }
  const { height, width } = dimensions
  const decision = decideImage({
    hasTransparency:
      props.mimeType === "image/png" &&
      (await hasRealTransparency(props.bytes)),
    height,
    mimeType: props.mimeType,
    size: props.bytes.length,
    width,
  })
  if (decision.action === "skip") {
    return { action: "keep", height, width }
  }
  let last: Awaited<ReturnType<typeof optimizeImageForStorage>> | null = null
  for (const quality of QUALITY_STEPS) {
    last = await optimizeImageForStorage({
      bytes: props.bytes,
      mimeType: props.mimeType,
      overrides: {
        force: true,
        maxSize: IMAGE_MAX_SIZE,
        png: decision.keepPng,
        quality,
      },
      profile: "media",
    })
    if (!last.optimized) {
      // Animated or undecodable: re-encoding would lose it. Keep the source.
      return { action: "keep", height, width }
    }
    if (decision.keepPng || last.bytes.length <= IMAGE_MAX_BYTES) {
      break
    }
  }
  if (
    !last?.optimized ||
    last.width === undefined ||
    last.height === undefined
  ) {
    return { action: "keep", height, width }
  }
  return {
    action: "converted",
    bytes: last.bytes,
    height: last.height,
    mimeType: last.mimeType,
    width: last.width,
  }
}
