import { TelegramAPIException } from "../exception"

/** The Bot API's limit on a file a bot uploads. */
export const TELEGRAM_UPLOAD_MAX_BYTES = 50 * 1024 * 1024

const DOWNLOAD_TIMEOUT_MS = 30_000

/** Status given to a failure worth retrying, categorised as a network error. */
const TEMPORARY_FAILURE_STATUS = 503

export type TelegramUploadFile = { blob: Blob; filename: string }

const filenameFromUrl = (url: string, fallback: string): string => {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop()
    return last ? decodeURIComponent(last) : fallback
  } catch {
    return fallback
  }
}

const readCapped = async (
  response: Response,
): Promise<Uint8Array<ArrayBuffer>> => {
  const reader = response.body?.getReader()
  if (!reader) {
    return new Uint8Array(new ArrayBuffer(0))
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    total += value.byteLength
    if (total > TELEGRAM_UPLOAD_MAX_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new TelegramAPIException("File is too big to upload to Telegram")
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/**
 * Downloads a file the bot must upload rather than pass by URL: Telegram
 * does not take a video note by URL at all, and takes a voice message by URL
 * only as an OGG under 1 MB. The URL is the step's media, which the worker
 * has already fetched to store the message attachment.
 */
export const downloadTelegramUpload = async (
  url: string,
  fallbackName: string,
): Promise<TelegramUploadFile> => {
  let response: Response
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
  } catch (error) {
    // Unreachable host or timeout: temporary, unlike a bad step. The cause
    // goes in the message, not as the origin, so `rescue` keeps the status.
    const cause = error instanceof Error ? `: ${error.message}` : ""
    throw new TelegramAPIException(
      `Failed to download media for Telegram${cause}`,
      TEMPORARY_FAILURE_STATUS,
      "mediaDownloadFailed",
    )
  }
  if (!response.ok) {
    // A 5xx from the media host is temporary; a 4xx means the file is gone.
    throw new TelegramAPIException(
      `Failed to download media for Telegram (HTTP ${response.status})`,
      response.status >= 500 ? TEMPORARY_FAILURE_STATUS : 400,
      "mediaDownloadFailed",
    )
  }
  const declared = Number(response.headers.get("content-length"))
  if (Number.isFinite(declared) && declared > TELEGRAM_UPLOAD_MAX_BYTES) {
    throw new TelegramAPIException("File is too big to upload to Telegram")
  }
  const bytes = await readCapped(response)
  const type = response.headers.get("content-type") ?? undefined
  return {
    blob: new Blob([bytes], type ? { type } : {}),
    filename: filenameFromUrl(url, fallbackName),
  }
}

/**
 * The multipart body of a send: every scalar field as text, objects (the
 * keyboard) as JSON, and the file under `fileField`.
 */
export const buildTelegramUploadForm = (
  fields: Record<string, unknown>,
  fileField: string,
  file: TelegramUploadFile,
): FormData => {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || key === fileField) {
      continue
    }
    form.append(
      key,
      typeof value === "object" ? JSON.stringify(value) : String(value),
    )
  }
  form.append(fileField, file.blob, file.filename)
  return form
}
