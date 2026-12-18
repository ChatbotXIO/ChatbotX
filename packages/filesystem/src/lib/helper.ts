import imageSize from "image-size"
import { uploaderLogger } from "./logger"
import type { UploadedFile } from "./schema"

// Helper function to join paths with a single separator, to avoid Edge Runtime issue
export const pathJoin = (...parts: string[]): string => {
  const sep = "/"
  return parts.join(sep).replace(new RegExp(`${sep}{1,}`, "g"), sep)
}

export function guessFileTypeFromMimeType(mimeType: string) {
  const prefix = mimeType.split("/")[0]

  switch (prefix) {
    case "image":
      return "image"
    case "video":
      return "video"
    case "audio":
      return "audio"
    default:
      return "file"
  }
}

export async function getImageDimensions(mimeType: string, buffer: Buffer) {
  const imageDimensions: Pick<
    UploadedFile,
    "mimeType" | "fileType" | "width" | "height"
  > = {
    mimeType,
    fileType: guessFileTypeFromMimeType(mimeType),
  }
  if (mimeType.startsWith("image/")) {
    // try to find image dimensions
    try {
      const { width, height } = await imageSize(new Uint8Array(buffer))
      imageDimensions.width = width
      imageDimensions.height = height
    } catch (error) {
      uploaderLogger.warn(error, "Unable to retrieve image dimensions")

      // force image to file
      imageDimensions.fileType = "file"
      imageDimensions.mimeType = "application/octet-stream"
    }
  }

  return imageDimensions
}

const getDatePrefix = (): string => {
  const date = new Date()
  return date.toISOString().split("T")[0].replace(/-/g, "/")
}

export const getStoragePrefix = (workspaceId: string): string =>
  `public/ws/${workspaceId}/${getDatePrefix()}`

export type ChannelMediaLocation = {
  channel: string
  workspaceId: string
  integrationId: string
}

// Channel first, so a storage lifecycle rule can target one channel across
// every workspace with a single prefix (rules match a key prefix, no wildcard).
const getChannelMediaPath = (location: ChannelMediaLocation): string =>
  `${location.channel}/${location.workspaceId}/${location.integrationId}/${getDatePrefix()}`

/** Media received from a channel, uploaded `public-read`. */
export const getChannelMediaPrefix = (location: ChannelMediaLocation): string =>
  `public/${getChannelMediaPath(location)}`

/** Private mirrored copies of channel media (history sync, on-demand). */
export const getMirroredChannelMediaPrefix = (
  location: ChannelMediaLocation,
): string => `workspace/${getChannelMediaPath(location)}`

/**
 * Whether a storage read failed because the object is not there. A HEAD has no
 * body, so S3-compatible servers do not agree on the error name (`NotFound`,
 * `NoSuchKey`, or `UnknownError` with a 404 status): the status is the check.
 */
export function isStorageObjectMissing(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  const status = (error as { $metadata?: { httpStatusCode?: number } })
    .$metadata?.httpStatusCode
  return (
    status === 404 ||
    error.name === "NotFound" ||
    error.name === "NoSuchKey" ||
    error.name === "InvalidRange"
  )
}

/** S3 answers a failed `If-Match` / `x-amz-copy-source-if-match` with 412; compatible servers do not all name it. */
export function isPreconditionFailed(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "PreconditionFailed" ||
      (error as { $metadata?: { httpStatusCode?: number } }).$metadata
        ?.httpStatusCode === 412)
  )
}
