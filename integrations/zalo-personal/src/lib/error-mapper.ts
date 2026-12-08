import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { ZaloApiError } from "zca-js"

/** `ChannelError.code` of a Zalo Web session Zalo no longer accepts. */
export const ZALO_SESSION_INVALID_CODE = "zalo_personal_session_invalid"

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

/**
 * Lowercased substrings of Zalo's (Vietnamese or English) error messages.
 * Zalo documents none of them; these are the ones observed in the wild, and
 * anything else stays `UNKNOWN` (retried by the worker's default policy).
 */
const RATE_LIMITED_PATTERNS = [
  "too many",
  "quá nhiều",
  "spam",
  "thử lại sau",
  "try again later",
]
const USER_BLOCKED_PATTERNS = ["blocked", "bị chặn", "đã chặn", "chặn tin"]
const INVALID_RECIPIENT_PATTERNS = [
  "không tồn tại",
  "not exist",
  "user not found",
  "invalid user",
  "tài khoản bị khóa",
]
const AUTH_PATTERNS = [
  "đăng nhập",
  "login",
  "session",
  "cookie",
  "phiên",
  "khởi tạo ngữ cảnh",
]

const matches = (text: string, patterns: readonly string[]): boolean =>
  patterns.some((pattern) => text.includes(pattern))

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
    type: "zaloPersonalError",
  }).setOriginError(error) as ChannelError

/**
 * What zca-js throws when Zalo answered but would not open the session
 * (expired, logged out on the phone, replaced by another Zalo Web login) or
 * the stored session is incomplete. Anything else — an HTTP 5xx
 * (`Failed to fetch login info: Bad Gateway`), a body that is not JSON, a
 * dropped socket — is temporary and must not force a new QR scan.
 */
const LOGIN_REFUSED_PATTERNS = [
  "đăng nhập thất bại",
  "khởi tạo ngữ cảnh thất bại",
  "missing required params",
]

const isLoginRefused = (error: unknown): boolean =>
  error instanceof ZaloApiError &&
  matches(error.message.toLowerCase(), LOGIN_REFUSED_PATTERNS)

/**
 * A failed login: a refused session needs a new QR scan (`AUTH_FAILED`);
 * any other failure is temporary and retried.
 */
export const toZaloPersonalLoginError = (error: unknown): ChannelError => {
  if (error instanceof ChannelError) {
    return error
  }
  if (isLoginRefused(error)) {
    return wrap(
      error,
      "Zalo no longer accepts this account's session; scan the QR code again",
      ChannelErrorCategory.AUTH_FAILED,
      ZALO_SESSION_INVALID_CODE,
    )
  }
  return wrap(
    error,
    "Could not log in to Zalo right now",
    ChannelErrorCategory.NETWORK_ERROR,
  )
}

/** Maps an error from a Zalo call (send, lookup, typing) to a `ChannelError`. */
export const toZaloPersonalChannelError = (error: unknown): ChannelError => {
  if (error instanceof ChannelError) {
    return error
  }
  if (isNetworkError(error)) {
    return wrap(
      error,
      "Zalo request failed",
      ChannelErrorCategory.NETWORK_ERROR,
    )
  }
  const message = error instanceof Error ? error.message : String(error)
  const text = message.toLowerCase()
  const code =
    error instanceof ZaloApiError ? (error.code ?? undefined) : undefined
  if (matches(text, RATE_LIMITED_PATTERNS)) {
    return wrap(error, message, ChannelErrorCategory.RATE_LIMITED, code)
  }
  if (matches(text, USER_BLOCKED_PATTERNS)) {
    return wrap(error, message, ChannelErrorCategory.USER_BLOCKED, code)
  }
  if (matches(text, INVALID_RECIPIENT_PATTERNS)) {
    return wrap(error, message, ChannelErrorCategory.INVALID_RECIPIENT, code)
  }
  if (matches(text, AUTH_PATTERNS)) {
    return wrap(
      error,
      message,
      ChannelErrorCategory.AUTH_FAILED,
      ZALO_SESSION_INVALID_CODE,
    )
  }
  return wrap(error, message, ChannelErrorCategory.UNKNOWN, code)
}

/** Whether the error means the stored session is dead (a new QR scan is due). */
export const isZaloPersonalSessionError = (error: unknown): boolean =>
  error instanceof ChannelError &&
  error.category === ChannelErrorCategory.AUTH_FAILED &&
  error.code === ZALO_SESSION_INVALID_CODE
