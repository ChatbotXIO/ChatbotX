import {
  baseContentType,
  guardedGet,
  readCapped,
} from "@chatbotx.io/business/net/guarded-get"
import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import type { ImageInput } from "tca-js"

/**
 * TikTok Web uploads a photo from bytes, so ChatbotX downloads it first. The
 * URL is authored by the workspace (a flow step, an agent's upload), so the
 * download goes through the SSRF-vetted GET: no private addresses, every
 * redirect re-checked, the socket pinned to the vetted IP.
 */
const MAX_MEDIA_BYTES = 25 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 3

/** TikTok picks the format from the file name's extension. */
const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
}

const invalid = (message: string): ChannelError =>
  new ChannelError(message, ChannelErrorCategory.PAYLOAD_INVALID, {
    type: "tiktokPersonalError",
  })

/** Downloads `url` and shapes it as a `tca-js` image. */
export const loadOutgoingImage = async (url: string): Promise<ImageInput> => {
  const { response } = await guardedGet({
    start: url,
    headers: { accept: "image/*" },
    maxRedirects: MAX_REDIRECTS,
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    fail: (failure) =>
      failure === "timeout" || failure === "unreachable"
        ? new ChannelError(
            `Could not download ${url} (${failure})`,
            ChannelErrorCategory.NETWORK_ERROR,
            { type: "tiktokPersonalError" },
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
  const contentType = baseContentType(response.headers.get("content-type"))
  const extension = EXTENSION_BY_MIME[contentType]
  if (!extension) {
    throw invalid(`${url} is not an image TikTok can show (${contentType})`)
  }
  return { data: bytes, filename: `image.${extension}` }
}
