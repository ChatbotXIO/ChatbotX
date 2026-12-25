import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { TikTokError } from "tca-js"
import { TiktokProxyBlockedError } from "./proxy"

/** `ChannelError.code` of a TikTok Web session TikTok no longer accepts. */
export const TIKTOK_SESSION_INVALID_CODE = "tiktok_personal_session_invalid"

const NETWORK_ERROR_NAMES = new Set(["AbortError", "TimeoutError"])
const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
])

const isNetworkError = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false
  }
  if (NETWORK_ERROR_NAMES.has(error.name)) {
    return true
  }
  // Node's fetch wraps socket errors: `TypeError("fetch failed", { cause })`.
  const cause = (error as { cause?: { code?: unknown } }).cause
  const code = (error as { code?: unknown }).code ?? cause?.code
  if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) {
    return true
  }
  return error instanceof TypeError && error.message === "fetch failed"
}

const wrap = (
  error: unknown,
  message: string,
  category: ChannelErrorCategory,
  code?: string | number,
): ChannelError =>
  new ChannelError(message, category, {
    ...(code === undefined ? {} : { code }),
    type: "tiktokPersonalError",
  }).setOriginError(error) as ChannelError

/**
 * `SESSION_EXPIRED`: the cookies are no longer logged in. `SESSION_BLOCKED`:
 * TikTok's gateway refuses the session (a send without valid signing keys).
 * Both need a new QR scan.
 */
const SESSION_CODES = new Set(["SESSION_EXPIRED", "SESSION_BLOCKED"])

/** Maps an error from a TikTok call (login, send, lookup) to a `ChannelError`. */
export const toTiktokPersonalChannelError = (error: unknown): ChannelError => {
  if (error instanceof ChannelError) {
    return error
  }
  if (error instanceof TikTokError) {
    if (SESSION_CODES.has(error.code)) {
      return wrap(
        error,
        "TikTok no longer accepts this account's session; scan the QR code again",
        ChannelErrorCategory.AUTH_FAILED,
        TIKTOK_SESSION_INVALID_CODE,
      )
    }
    if (error.code === "HTTP_ERROR") {
      return wrap(
        error,
        error.message,
        ChannelErrorCategory.NETWORK_ERROR,
        error.upstream,
      )
    }
    if (error.code === "UPLOAD_FAILED" || error.code === "DOWNLOAD_FAILED") {
      return wrap(
        error,
        error.message,
        ChannelErrorCategory.NETWORK_ERROR,
        error.upstream,
      )
    }
    return wrap(
      error,
      error.message,
      ChannelErrorCategory.UNKNOWN,
      error.upstream,
    )
  }
  // The proxy's address failed the SSRF check: as unreachable as a dead one.
  if (error instanceof TiktokProxyBlockedError) {
    return wrap(error, error.message, ChannelErrorCategory.NETWORK_ERROR)
  }
  if (isNetworkError(error)) {
    return wrap(
      error,
      "TikTok request failed",
      ChannelErrorCategory.NETWORK_ERROR,
    )
  }
  const message = error instanceof Error ? error.message : String(error)
  return wrap(error, message, ChannelErrorCategory.UNKNOWN)
}

/** Whether the error means the stored session is dead (a new QR scan is due). */
export const isTiktokPersonalSessionError = (error: unknown): boolean =>
  error instanceof ChannelError &&
  error.category === ChannelErrorCategory.AUTH_FAILED &&
  error.code === TIKTOK_SESSION_INVALID_CODE
