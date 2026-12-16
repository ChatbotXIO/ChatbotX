import { mediaLibraryService } from "@chatbotx.io/business"
import { isSsrfUnsafeUrl } from "@chatbotx.io/business/net/ssrf-guard"
import {
  AI_VIDEO_START_IMAGE,
  aiVideoStartImageRefusalOf,
} from "@chatbotx.io/utils/video-models"
import { imageSize } from "image-size"
import { logger } from "../lib/logger"
import { ObjectTooLargeError, readCappedObject } from "../shared/capped-object"

/** `errorCode`s a start or reference picture can end an AI video with (before anything is submitted or charged). */
const START_CODES = {
  invalid: "videoStartImageInvalid",
  missing: "videoStartImageMissing",
} as const
const REFERENCE_CODES = {
  invalid: "videoReferenceImageInvalid",
  missing: "videoReferenceImageMissing",
} as const

/** The whole create request must stay under 64 MB (docs); the pictures may use most of it as base64. */
const REQUEST_IMAGES_MAX_CHARS = 60 * 1024 * 1024

export type StartImage =
  | { imageUrl: string | null; ok: true }
  | { errorCode: string; ok: false }

type KnownFormat = (typeof AI_VIDEO_START_IMAGE.formats)[number]

const isKnownFormat = (format: string): format is KnownFormat =>
  AI_VIDEO_START_IMAGE.formats.some((known) => known === format)

/**
 * The picture to send as a first frame or reference image: the picture's
 * public address, or a base64 data URL when that address cannot be reached
 * from the internet (storage on localhost or a private host: the same SSRF
 * guard the app uses for every outbound address decides). The docs allow
 * `data:image/<format>;base64,<data>` (format lowercase) under the same 30 MB
 * limit. The picture is checked first (sides, aspect ratio, size, format), so a
 * picture the provider would refuse never starts a paid request.
 */
async function prepareImage(
  file: Awaited<ReturnType<typeof mediaLibraryService.findFiles>>[number],
  codes: typeof START_CODES | typeof REFERENCE_CODES,
): Promise<StartImage> {
  const fileId = file.id
  const invalid = (reason: string): StartImage => {
    logger.warn({ fileId, reason }, "The AI video picture is not usable")
    return { errorCode: codes.invalid, ok: false }
  }
  // A picture still being converted is used as stored (a URL imported for this
  // job is `processing` when the job starts); one whose conversion failed is not.
  if (file.status === "failed") {
    return invalid(`status ${file.status}`)
  }
  // The stored object's size (never the row's client-declared `size`), checked
  // before the download and capped during it: it must stay under `maxBytes`.
  let bytes: Buffer
  try {
    bytes = await readCappedObject(file.path, AI_VIDEO_START_IMAGE.maxBytes - 1)
  } catch (err) {
    if (err instanceof ObjectTooLargeError) {
      return invalid("tooLarge")
    }
    throw err
  }
  let size: ReturnType<typeof imageSize>
  try {
    size = imageSize(bytes)
  } catch {
    return invalid("unreadable")
  }
  // image-size names a JPEG `jpg`; the data URL wants the lowercase MIME subtype.
  const format = size.type === "jpg" ? "jpeg" : size.type
  if (!(format && isKnownFormat(format))) {
    return invalid(`format ${format}`)
  }
  const refusal = aiVideoStartImageRefusalOf({
    bytes: bytes.length,
    height: size.height,
    width: size.width,
  })
  if (refusal) {
    return invalid(refusal)
  }
  if (await isSsrfUnsafeUrl(file.url)) {
    return {
      imageUrl: `data:image/${format};base64,${bytes.toString("base64")}`,
      ok: true,
    }
  }
  return { imageUrl: file.url, ok: true }
}

/** `null` when the video has no first frame, else the first frame to send (see {@link prepareImage}). */
export async function prepareStartImage(
  workspaceId: string,
  fileId: string | null,
): Promise<StartImage> {
  if (!fileId) {
    return { imageUrl: null, ok: true }
  }
  const [file] = await mediaLibraryService.findFiles({
    ids: [fileId],
    workspaceId,
  })
  return file
    ? await prepareImage(file, START_CODES)
    : { errorCode: START_CODES.missing, ok: false }
}

export type ReferenceImages =
  | { imageUrls: string[]; ok: true }
  | { errorCode: string; ok: false }

/** Every reference image, checked and sent like a first frame, in the seller's order; together they must fit the request. */
export async function prepareReferenceImages(
  workspaceId: string,
  fileIds: string[],
): Promise<ReferenceImages> {
  if (fileIds.length === 0) {
    return { imageUrls: [], ok: true }
  }
  const files = await mediaLibraryService.findFiles({
    ids: fileIds,
    workspaceId,
  })
  const byId = new Map(files.map((file) => [file.id, file]))
  const imageUrls: string[] = []
  let chars = 0
  for (const id of fileIds) {
    const file = byId.get(id)
    if (!file) {
      return { errorCode: REFERENCE_CODES.missing, ok: false }
    }
    const prepared = await prepareImage(file, REFERENCE_CODES)
    if (!prepared.ok) {
      return prepared
    }
    chars += prepared.imageUrl?.length ?? 0
    if (chars > REQUEST_IMAGES_MAX_CHARS) {
      logger.warn(
        { fileIds },
        "The AI video reference images are too large together",
      )
      return { errorCode: REFERENCE_CODES.invalid, ok: false }
    }
    if (prepared.imageUrl) {
      imageUrls.push(prepared.imageUrl)
    }
  }
  return { imageUrls, ok: true }
}
