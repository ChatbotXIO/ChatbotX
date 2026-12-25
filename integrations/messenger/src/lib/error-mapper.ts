import {
  type AppInspectionFailure,
  appInspectionFailures,
  ChannelError,
  ChannelErrorCategory,
  ChannelErrorReason,
  UNKNOWN_ERROR,
} from "@chatbotx.io/sdk"
import {
  type ChannelErrorSource,
  MessengerException,
  parseOriginError,
} from "../exception"

function extractApiFields(exc: MessengerException): ChannelErrorSource {
  return {
    message: exc.message,
    code: exc.code,
    subCode: exc.subCode ?? null,
    type: exc.type,
    httpStatusCode: exc.httpStatusCode,
  }
}

// === Facebook API base error code categorization ===

const AUTH_FAILED_CODES = new Set([
  102, // Invalid API session
  190, // Access token expired
  458, // App not installed / user not authenticated
  459, // User checkpoint required
  460, // Password changed
  463, // Access token expired
  464, // Unconfirmed user
  467, // Invalid access token
  492, // Invalid session / user has no role on page
])

/** The token or its session is refused, by code; `AUTH_FAILED` alone also covers any uncoded `OAuthException`. */
export const isTokenError = (error: ChannelError): boolean =>
  AUTH_FAILED_CODES.has(Number(error.code))

const PERMISSION_DENIED_CODES = new Set([
  3, // Missing capability or permissions
  10, // Permission denied
  341, // Application limit reached
  368, // Temporarily blocked for policy violations
])

// developers.facebook.com/docs/graph-api/overview/rate-limiting: every code
// below means "stop calling and wait", never "this request is invalid". Each
// carries the `rate_limited` reason (read by the contact scan) and, being in
// this table with a `category`, keeps message sends auto-retrying as before.
type RateLimitEntry = { category?: ChannelErrorCategory }

const RATE_LIMIT_CODES: ReadonlyMap<number, RateLimitEntry> = new Map([
  [4, { category: ChannelErrorCategory.RATE_LIMITED }], // API rate limit reached
  [17, { category: ChannelErrorCategory.RATE_LIMITED }], // User API rate limit reached
  [32, { category: ChannelErrorCategory.RATE_LIMITED }], // Page-level rate limit reached
  [613, { category: ChannelErrorCategory.RATE_LIMITED }], // Custom rate limit (incl. subcode 1996: inconsistent request pattern)
  [80_001, { category: ChannelErrorCategory.RATE_LIMITED }], // Business Use Case limit: Pages
  [80_006, { category: ChannelErrorCategory.RATE_LIMITED }], // Business Use Case limit: Messenger
])

const PAYLOAD_INVALID_CODES = new Set([
  506, // Duplicate post
  1_609_005, // Error scraping link preview
])

const NETWORK_ERROR_CODES = new Set([
  1, // Unknown API error
  2, // Service unavailable
])

// FB Send API: recipient cannot receive messages (blocked page / opted out / unreachable).
const USER_BLOCKED_CODES = new Set([
  551, // This person isn't available right now
])

// FB Send API: code 200 (permission) + subcode 1545041 = user opted out of messages.
const USER_BLOCKED_SUBCODES = new Set([1_545_041])

function categorize(
  code: number | undefined,
  subCode: number | string | undefined,
  type: string | undefined,
): ChannelErrorCategory {
  if (code === undefined) {
    return ChannelErrorCategory.UNKNOWN
  }

  if (AUTH_FAILED_CODES.has(code)) {
    return ChannelErrorCategory.AUTH_FAILED
  }

  const rateLimitCategory = RATE_LIMIT_CODES.get(code)?.category
  if (rateLimitCategory) {
    return rateLimitCategory
  }

  if (USER_BLOCKED_CODES.has(code)) {
    return ChannelErrorCategory.USER_BLOCKED
  }

  if (
    code === 200 &&
    subCode !== undefined &&
    USER_BLOCKED_SUBCODES.has(Number(subCode))
  ) {
    return ChannelErrorCategory.USER_BLOCKED
  }

  // 200-299 = API Permission range
  if (PERMISSION_DENIED_CODES.has(code) || (code >= 200 && code <= 299)) {
    return ChannelErrorCategory.PERMISSION_DENIED
  }

  if (NETWORK_ERROR_CODES.has(code)) {
    return ChannelErrorCategory.NETWORK_ERROR
  }

  if (PAYLOAD_INVALID_CODES.has(code)) {
    return ChannelErrorCategory.PAYLOAD_INVALID
  }

  if (type === "OAuthException") {
    return ChannelErrorCategory.AUTH_FAILED
  }

  return ChannelErrorCategory.UNKNOWN
}

// Account-level send blocks, keyed `code` or `code:subCode`. Sources:
// developers.facebook.com/docs/messenger-platform/error-codes. Meta's code 368
// is deliberately absent: it also covers non-messaging policy blocks.
const ACCOUNT_SEND_BLOCK_REASONS: ReadonlyMap<string, ChannelErrorReason> =
  new Map([
    ["2022", ChannelErrorReason.ACCOUNT_POLICY_BLOCKED], // commerce messaging disabled
    ["10:1893063", ChannelErrorReason.ACCOUNT_SEND_RESTRICTED], // Page temporarily restricted from sending
  ])

function resolveReason(
  code: number | undefined,
  subCode: number | string | undefined,
): ChannelErrorReason | undefined {
  if (code === undefined) {
    return
  }
  if (RATE_LIMIT_CODES.has(code)) {
    return ChannelErrorReason.RATE_LIMITED
  }

  return (
    ACCOUNT_SEND_BLOCK_REASONS.get(`${code}:${subCode}`) ??
    ACCOUNT_SEND_BLOCK_REASONS.get(String(code))
  )
}

function defaultHttpStatus(category: ChannelErrorCategory): number {
  switch (category) {
    case ChannelErrorCategory.RATE_LIMITED:
      return 429
    case ChannelErrorCategory.AUTH_FAILED:
      return 401
    case ChannelErrorCategory.PERMISSION_DENIED:
    case ChannelErrorCategory.USER_BLOCKED:
      return 403
    case ChannelErrorCategory.NETWORK_ERROR:
      return 503
    default:
      return 400
  }
}

function mapApiFields(fields: ChannelErrorSource): ChannelError {
  const numCode = typeof fields.code === "number" ? fields.code : undefined
  const category = categorize(numCode, fields.subCode ?? undefined, fields.type)
  return new ChannelError(fields.message ?? UNKNOWN_ERROR.message, category, {
    code: fields.code ?? UNKNOWN_ERROR.code,
    httpStatusCode: fields.httpStatusCode ?? defaultHttpStatus(category),
    subCode: fields.subCode,
    type: fields.type,
    reason: resolveReason(numCode, fields.subCode ?? undefined),
  })
}

// === Thread-control (Handover Protocol) rejection ===

/**
 * Error sub-codes Meta returns when a Send API call is refused because another
 * app owns the thread. Meta has not published them, so this stays empty until
 * one is captured from a real rejection (same stance as the WhatsApp set);
 * the local send gate covers known-standby threads. A refusal is only ever
 * read from a permission-category error, never from the code alone.
 */
export const THREAD_CONTROL_REJECTION_SUBCODES: ReadonlySet<number> =
  new Set<number>([])

export function isThreadControlRejection(error: ChannelError): boolean {
  return (
    error.category === ChannelErrorCategory.PERMISSION_DENIED &&
    error.subCode !== null &&
    error.subCode !== undefined &&
    THREAD_CONTROL_REJECTION_SUBCODES.has(Number(error.subCode))
  )
}

// === Revoked / invalidated access token detection ===
// FB Graph signals revoked tokens via OAuthException + code 190 + specific subcodes:
//   458 = app not installed / user not authenticated
//   460 = password changed
//   463 = access token expired
//   467 = invalid access token
const REVOKED_TOKEN_SUBCODES = new Set([458, 460, 463, 467])

export function isRevokedTokenError(error: unknown): boolean {
  if (!(error instanceof MessengerException)) {
    return false
  }

  const mappedError = mapToChannelError(error)

  return (
    mappedError.category === ChannelErrorCategory.AUTH_FAILED &&
    mappedError.code === 190 &&
    mappedError.subCode !== null &&
    REVOKED_TOKEN_SUBCODES.has(Number(mappedError.subCode))
  )
}

// === Disconnect-safe error detection ===
// `DELETE /{page-id}/subscribed_apps` (app access token) fails *permanently*
// when the page-side link is already gone; retrying can never succeed, so the
// local teardown must proceed. Transient failures (rate limits, 5xx, network)
// are deliberately excluded so the operator retries them instead of tearing
// down on a failure that would have succeeded a minute later.
//
// Sources: developers.facebook.com/docs/graph-api/guides/error-handling and
// developers.facebook.com/docs/graph-api/reference/page/subscribed_apps.

// Page (or page ID) no longer resolvable from the app's point of view.
const PAGE_GONE_CODES = new Set([
  803, // Some of the aliases you requested do not exist
])

// Code 100 is the generic "Invalid parameter"; only these variants mean "gone".
const PAGE_GONE_SUBCODES_FOR_CODE_100 = new Set([
  33, // Object does not exist / cannot be loaded due to missing permissions
])

// "(#100) App is not installed: <pageId>" — the page admin already removed the
// app. Meta emits this with no error_subcode, so the message is the only key.
const APP_NOT_INSTALLED_PATTERN = /app is not installed/i

// The app lost its standing on the page; only a reconnect can restore it, so
// the unsubscribe is knowingly abandoned: if Meta still holds a subscription
// it stays there, and the warn log at the call site is the audit trail. That
// trade is the point — the alternative is an integration the operator can
// never delete. Meta's transient policy blocks (341, 368) are deliberately
// NOT here: those clear on their own, so the operator should retry.
const PERMISSION_LOST_CODES = new Set([
  10, // Permission denied
  200, // Permissions error
  210, // User not visible
])

const INVALID_PARAMETER_CODE = 100

// "(#190) Error validating application. Invalid application ID." — the app id
// stored on the page does not exist at Meta any more, so no request made for
// that app can ever succeed and only reconnecting through a live app helps;
// like PERMISSION_LOST_CODES the unsubscribe is abandoned. Only the "Invalid
// application ID" wording counts: a wrong app secret on this deployment
// ("Error validating client secret") is fixable config and must surface.
const OAUTH_EXCEPTION_CODE = 190
const INVALID_APPLICATION_ID_PATTERN = /invalid application id/i

/**
 * True when the remote unsubscribe can never succeed by retrying, so the
 * caller should drop the local integration anyway. Covers a revoked page
 * token, an already-uninstalled app, a deleted/unreachable page, lost
 * page permissions, and an app id that no longer exists. Everything else (transient, unknown, non-Messenger)
 * returns false and must surface to the user.
 */
export function isDisconnectSafeError(error: unknown): boolean {
  if (!(error instanceof MessengerException)) {
    return false
  }

  if (isRevokedTokenError(error)) {
    return true
  }

  const code = typeof error.code === "number" ? error.code : undefined
  if (code === undefined) {
    return false
  }

  if (PAGE_GONE_CODES.has(code) || PERMISSION_LOST_CODES.has(code)) {
    return true
  }

  if (
    code === OAUTH_EXCEPTION_CODE &&
    INVALID_APPLICATION_ID_PATTERN.test(error.message)
  ) {
    return true
  }

  if (code !== INVALID_PARAMETER_CODE) {
    return false
  }

  const subCode =
    error.subCode === null || error.subCode === undefined
      ? undefined
      : Number(error.subCode)
  if (subCode !== undefined && PAGE_GONE_SUBCODES_FOR_CODE_100.has(subCode)) {
    return true
  }

  return APP_NOT_INSTALLED_PATTERN.test(error.message)
}

// === App credential inspection failures ===
// A failure of an app-token call (`debug_token` run with an app's own
// `APP_ID|APP_SECRET`) means one of three things for the caller.

// "(#190) Error validating client secret." — the secret stored for this app is
// wrong; `isDisconnectSafeError` deliberately leaves it surfaced, here it is the
// answer. The "Invalid application ID" wording is the one it already matches.
const INVALID_CLIENT_SECRET_PATTERN = /validating client secret/i

const HTTP_REQUEST_TIMEOUT = 408
const HTTP_SERVER_ERROR = 500

/**
 * Classifies a failed app-token call. Only an error that carries a numeric
 * Graph code is evidence about the app: a timeout, a failed fetch or an
 * unexpected reply has none and is `transient`, as is a rate limit, a 5xx or a
 * Graph "unknown error". Wrong app credentials are `appCredentialsInvalid`;
 * every other numeric-code rejection is `rejected`.
 */
export function classifyAppInspectionFailure(
  error: unknown,
): AppInspectionFailure {
  if (
    !(error instanceof MessengerException) ||
    typeof error.code !== "number"
  ) {
    return appInspectionFailures.enum.transient
  }
  if (
    error.code === OAUTH_EXCEPTION_CODE &&
    (INVALID_APPLICATION_ID_PATTERN.test(error.message) ||
      INVALID_CLIENT_SECRET_PATTERN.test(error.message))
  ) {
    return appInspectionFailures.enum.appCredentialsInvalid
  }
  const { category } = mapToChannelError(error)
  const isTransient =
    category === ChannelErrorCategory.RATE_LIMITED ||
    category === ChannelErrorCategory.NETWORK_ERROR ||
    error.httpStatusCode >= HTTP_SERVER_ERROR ||
    error.httpStatusCode === HTTP_REQUEST_TIMEOUT
  return isTransient
    ? appInspectionFailures.enum.transient
    : appInspectionFailures.enum.rejected
}

export function mapToChannelError(rawError: unknown): ChannelError {
  if (rawError instanceof ChannelError) {
    return rawError
  }

  if (rawError instanceof MessengerException) {
    return mapApiFields(extractApiFields(rawError))
  }

  return mapApiFields(parseOriginError(rawError))
}
