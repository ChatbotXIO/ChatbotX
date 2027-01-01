import { isSafeContentType } from "@chatbotx.io/utils/safe-content-type"

/**
 * Non-standard MIME types some clients and hosts send, mapped to the registered
 * type. Meta (WhatsApp, Messenger, Instagram) fetches a media link and checks
 * the `Content-Type` it is served with — an object stored as `image/jpg` is
 * rejected (WhatsApp error 131053) even though its bytes are a valid JPEG.
 */
const MIME_TYPE_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
}

/**
 * Lowercases the base type and replaces a known non-standard alias with its
 * registered type, keeping any parameters (`; charset=utf-8`). Unknown types
 * pass through unchanged.
 */
export function normalizeMimeType(mimeType: string): string {
  const separator = mimeType.indexOf(";")
  const base = (separator === -1 ? mimeType : mimeType.slice(0, separator))
    .trim()
    .toLowerCase()
  const params = separator === -1 ? "" : mimeType.slice(separator)
  return `${MIME_TYPE_ALIASES[base] ?? base}${params}`
}

const DOWNLOAD_CONTENT_TYPE = "application/octet-stream"

/**
 * The `ContentType` / `ContentDisposition` an object is stored with: a plain
 * download unless the type is known to be safe to open in a browser.
 * The type itself is replaced because some S3-compatible servers do not return
 * the disposition.
 */
export function toStoredContentHeaders(input: {
  contentType?: string
  contentDisposition?: string
}): { ContentType: string; ContentDisposition?: string } {
  const { contentType, contentDisposition } = input
  if (contentType === undefined || !isSafeContentType(contentType)) {
    return {
      ContentType: DOWNLOAD_CONTENT_TYPE,
      ContentDisposition: contentDisposition ?? "attachment",
    }
  }
  return {
    ContentType: normalizeMimeType(contentType),
    ...(contentDisposition === undefined
      ? {}
      : { ContentDisposition: contentDisposition }),
  }
}
