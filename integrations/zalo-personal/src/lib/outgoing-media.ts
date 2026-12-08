import {
  baseContentType,
  guardedGet,
  readCapped,
} from "@chatbotx.io/business/net/guarded-get"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { imageSize } from "image-size"
import type { AttachmentSource } from "zca-js"

/**
 * Zalo Web uploads a file from bytes, so ChatbotX downloads it first. The URL
 * is authored by the workspace (a flow step, an agent's upload), so the
 * download goes through the SSRF-vetted GET: no private addresses, every
 * redirect re-checked, the socket pinned to the vetted IP.
 */
const MAX_MEDIA_BYTES = 25 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 3

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "gif"])
const EXTENSION_PATTERN = /^[a-z0-9]{1,8}$/
const UNSAFE_NAME_CHARACTERS = /[^\p{L}\p{N}._ -]/gu

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "application/pdf": "pdf",
}

export type OutgoingMediaKind = "image" | "gif" | "file"

const invalid = (message: string): ChannelError =>
  new ChannelError(message, ChannelErrorCategory.PAYLOAD_INVALID, {
    type: "zaloPersonalError",
  })

const extensionFromPath = (url: string): string | undefined => {
  try {
    const last = new URL(url).pathname.split("/").pop() ?? ""
    const dot = last.lastIndexOf(".")
    if (dot <= 0) {
      return
    }
    const extension = last.slice(dot + 1).toLowerCase()
    return EXTENSION_PATTERN.test(extension) ? extension : undefined
  } catch {
    return
  }
}

const baseNameFromPath = (url: string): string | undefined => {
  try {
    const last = decodeURIComponent(
      new URL(url).pathname.split("/").pop() ?? "",
    )
    const dot = last.lastIndexOf(".")
    const stem = (dot > 0 ? last.slice(0, dot) : last)
      .replace(UNSAFE_NAME_CHARACTERS, "_")
      .slice(0, 80)
      .trim()
    return stem || undefined
  } catch {
    return
  }
}

/**
 * The file name Zalo shows, with an extension Zalo uses to pick photo vs
 * file: a photo must end in an image extension, anything else is a file.
 */
export const buildFileName = (input: {
  url: string
  contentType: string
  kind: OutgoingMediaKind
}): `${string}.${string}` => {
  const fromMime = EXTENSION_BY_MIME[input.contentType]
  const fromPath = extensionFromPath(input.url)
  let extension = fromPath ?? fromMime ?? "bin"
  if (input.kind === "gif") {
    extension = "gif"
  } else if (input.kind === "image" && !IMAGE_EXTENSIONS.has(extension)) {
    extension = fromMime && IMAGE_EXTENSIONS.has(fromMime) ? fromMime : "jpg"
  }
  const stem = baseNameFromPath(input.url) ?? input.kind
  return `${stem}.${extension}`
}

const downloadBytes = async (
  url: string,
): Promise<{ bytes: Buffer; contentType: string; finalUrl: string }> => {
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  const { finalUrl, response } = await guardedGet({
    start: url,
    headers: { accept: "*/*" },
    maxRedirects: MAX_REDIRECTS,
    signal,
    fail: (failure) =>
      failure === "timeout" || failure === "unreachable"
        ? new ChannelError(
            `Could not download ${url} (${failure})`,
            ChannelErrorCategory.NETWORK_ERROR,
            { type: "zaloPersonalError" },
          )
        : invalid(`Cannot send ${url}: ${failure}`),
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw invalid(`Downloading ${url} answered HTTP ${response.status}`)
  }
  const bytes = await readCapped(response, MAX_MEDIA_BYTES, () =>
    invalid(`${url} is larger than ${MAX_MEDIA_BYTES} bytes`),
  )
  if (bytes.length === 0) {
    throw invalid(`${url} is empty`)
  }
  return {
    bytes,
    contentType: baseContentType(response.headers.get("content-type")),
    finalUrl,
  }
}

/** Downloads `url` and shapes it as a `zca-js` attachment. */
export const loadOutgoingAttachment = async (
  url: string,
  kind: OutgoingMediaKind,
): Promise<Exclude<AttachmentSource, string>> => {
  const { bytes, contentType, finalUrl } = await downloadBytes(url)
  const filename = buildFileName({ url: finalUrl, contentType, kind })
  if (kind === "file") {
    return { data: bytes, filename, metadata: { totalSize: bytes.length } }
  }
  let dimensions: { width?: number; height?: number }
  try {
    dimensions = imageSize(bytes)
  } catch {
    throw invalid(`${url} is not an image Zalo can show`)
  }
  if (!(dimensions.width && dimensions.height)) {
    throw invalid(`${url} is not an image Zalo can show`)
  }
  return {
    data: bytes,
    filename,
    metadata: {
      totalSize: bytes.length,
      width: dimensions.width,
      height: dimensions.height,
    },
  }
}
