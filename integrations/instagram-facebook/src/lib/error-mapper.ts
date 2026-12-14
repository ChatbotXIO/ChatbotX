import {
  ChannelError,
  ChannelErrorCategory,
  ChannelErrorReason,
  UNKNOWN_ERROR,
} from "@chatbotx.io/sdk"
import { isGraphNothingToUnsubscribe } from "@chatbotx.io/utils/graph-error"
import {
  type ChannelErrorSource,
  InstagramException,
  parseOriginError,
} from "../exception"

function extractApiFields(exc: InstagramException): ChannelErrorSource {
  return {
    message: exc.message,
    code: exc.code,
    subCode: exc.subCode ?? null,
    type: exc.type,
    httpStatusCode: exc.httpStatusCode,
  }
}

// === Instagram Graph API + Direct messaging error categorization ===
// Combines FB Graph base codes (Direct messaging) with IG Content Publishing
// codes (per developers.facebook.com docs).

const AUTH_FAILED_CODES = new Set([
  190, // Access token expired (FB Graph)
])

const PERMISSION_DENIED_CODES = new Set([
  // "Application does not have the capability to make this API call" — the app
  // lacks a permission/feature, or the edge does not exist on the node being
  // addressed. Never retryable. Mirrors messenger's mapper.
  3,
  10, // Permission denied (FB Graph)
  24, // Permission error (IG Content Publishing)
  25, // IG account restricted/checkpointed
  368, // Temporarily blocked for policy violations
])

// developers.facebook.com/docs/graph-api/overview/rate-limiting: every code here
// means "stop calling and wait". A `category` makes message sends auto-retry;
// an entry without one only carries the `rate_limited` reason, so send behaviour
// is unchanged and just the contact scan (which reads the reason) backs off.
type RateLimitEntry = { category?: ChannelErrorCategory }

const RATE_LIMIT_CODES: ReadonlyMap<number, RateLimitEntry> = new Map([
  [4, { category: ChannelErrorCategory.RATE_LIMITED }], // App-level rate limit (FB Graph + IG spam)
  [17, { category: ChannelErrorCategory.RATE_LIMITED }], // User-level rate limit
  [613, { category: ChannelErrorCategory.RATE_LIMITED }], // Custom rate (FB Graph)
  [32, {}], // Page-level rate limit (user token)
  [80_001, {}], // Business Use Case limit: Pages
  [80_002, {}], // Business Use Case limit: Instagram
])

const QUOTA_EXCEEDED_CODES = new Set([
  9, // IG daily publishing limit
])

const USER_BLOCKED_CODES = new Set([
  551, // User blocked / account unavailable
])

const PAYLOAD_INVALID_CODES = new Set([
  1, // IG thumbnail offset invalid
  100, // Generic bad parameter (FB + IG)
  352, // Unsupported video format
  9004, // Media URI fetch failed
  9007, // Media not ready for publishing
  36_000, // Image size too large
  36_001, // Unsupported image format
  36_003, // Invalid aspect ratio
  36_004, // Caption too long
])

const NETWORK_ERROR_CODES = new Set([
  -1, // IG server / upload error (transient)
  -2, // Media download timeout / expired
])

// Subcode-specific overrides take precedence over code-based mapping
const SUBCODE_OVERRIDES = new Map<number, ChannelErrorCategory>([
  // 24h messaging window
  [2_018_028, ChannelErrorCategory.QUOTA_EXCEEDED],
  // Invalid IGID / no matching user
  [2_018_001, ChannelErrorCategory.INVALID_RECIPIENT],
  // User opted out of messages (FB Send API subcode under code 200)
  [1_545_041, ChannelErrorCategory.USER_BLOCKED],
  // IG Content Publishing subcodes
  [2_207_042, ChannelErrorCategory.QUOTA_EXCEEDED], // Daily publishing limit
  [2_207_050, ChannelErrorCategory.PERMISSION_DENIED], // Account restricted
  [2_207_051, ChannelErrorCategory.RATE_LIMITED], // Spam restriction
  [2_207_020, ChannelErrorCategory.PAYLOAD_INVALID], // Media expired
  [2_207_052, ChannelErrorCategory.PAYLOAD_INVALID], // Media URI fetch failed
])

function categorize(
  code: number | undefined,
  subcode: number | undefined,
  type: string | undefined,
): ChannelErrorCategory {
  if (subcode !== undefined && SUBCODE_OVERRIDES.has(subcode)) {
    const override = SUBCODE_OVERRIDES.get(subcode)
    if (override !== undefined) {
      return override
    }
  }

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

  if (QUOTA_EXCEEDED_CODES.has(code)) {
    return ChannelErrorCategory.QUOTA_EXCEEDED
  }

  if (USER_BLOCKED_CODES.has(code)) {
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

// Account-level send blocks keyed by subcode (code 100). Source:
// developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging-api
const ACCOUNT_SEND_BLOCK_REASONS: ReadonlyMap<number, ChannelErrorReason> =
  new Map([
    // The business was blocked from sending messages via the IG Messaging API
    [2_534_029, ChannelErrorReason.ACCOUNT_POLICY_BLOCKED],
  ])

function resolveReason(
  code: number | undefined,
  subCode: number | undefined,
): ChannelErrorReason | undefined {
  if (code !== undefined && RATE_LIMIT_CODES.has(code)) {
    return ChannelErrorReason.RATE_LIMITED
  }
  if (code !== 100 || subCode === undefined) {
    return
  }

  return ACCOUNT_SEND_BLOCK_REASONS.get(subCode)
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
  const numSubCode =
    typeof fields.subCode === "number" ? fields.subCode : undefined
  const category = categorize(numCode, numSubCode, fields.type)
  return new ChannelError(fields.message ?? UNKNOWN_ERROR.message, category, {
    code: fields.code ?? UNKNOWN_ERROR.code,
    httpStatusCode: fields.httpStatusCode ?? defaultHttpStatus(category),
    subCode: fields.subCode,
    type: fields.type,
    reason: resolveReason(numCode, numSubCode),
  })
}

// === Revoked / invalidated access token detection ===
// Facebook signals revoked/expired page tokens via OAuthException + code 190.
// Sub-codes: 458 = app not installed, 460 = password changed,
//   463 = access token expired, 467 = invalid access token.
// Code 190 with no subcode is ambiguous and is NOT treated as revoked, to
// avoid false-positive channel disconnects. Mirrors the Instagram Login
// variant (`integrations/instagram`), which already gates this way.
//
// Matching on `type === "OAuthException"` alone (as this did before) was wrong:
// Meta uses that type for unrelated failures such as code 3 ("Application does
// not have the capability to make this API call"), so a plain endpoint or
// capability error was reported as a revoked token and made the disconnect flow
// skip its remote teardown.
const REVOKED_TOKEN_SUBCODES = new Set([458, 460, 463, 467])

export function isRevokedTokenError(error: unknown): boolean {
  if (!(error instanceof InstagramException)) {
    return false
  }

  const mappedError = mapToChannelError(error)
  if (mappedError.subCode === null || mappedError.subCode === undefined) {
    return false
  }

  return (
    mappedError.category === ChannelErrorCategory.AUTH_FAILED &&
    mappedError.code === 190 &&
    REVOKED_TOKEN_SUBCODES.has(Number(mappedError.subCode))
  )
}

// === Temporary Graph failure detection ===
/**
 * A failure that says "try again later" (a rate limit, Meta's own outage),
 * not "you may not read this". A plain `Error` is not one: it carries no Graph
 * code to judge by.
 */
export function isTemporaryGraphError(error: unknown): boolean {
  if (!(error instanceof InstagramException)) {
    return false
  }
  const mapped = mapToChannelError(error)
  return (
    mapped.category === ChannelErrorCategory.RATE_LIMITED ||
    mapped.category === ChannelErrorCategory.NETWORK_ERROR ||
    mapped.reason === ChannelErrorReason.RATE_LIMITED ||
    Number(mapped.httpStatusCode) >= 500
  )
}

// === Disconnect-safe error detection ===
/** True when retrying the unsubscribe is pointless: the local disconnect proceeds. */
export function isDisconnectSafeError(error: unknown): boolean {
  if (!(error instanceof InstagramException)) {
    return false
  }
  return (
    isRevokedTokenError(error) ||
    isGraphNothingToUnsubscribe(mapToChannelError(error))
  )
}

// === Handover Protocol: "not the thread owner" detection ===
// Meta refuses a Send API call with code 200 + error_subcode 2534037 when the
// conversation is owned by another app (the Instagram inbox takes the thread
// as soon as a human replies from the app). The send is recoverable: take the
// thread back with POST /<page>/take_thread_control and retry once (s171).
const NOT_THREAD_OWNER_CODE = 200
const NOT_THREAD_OWNER_SUBCODE = 2_534_037

export function isNotThreadOwnerError(error: unknown): boolean {
  if (!(error instanceof InstagramException)) {
    return false
  }
  const mappedError = mapToChannelError(error)
  return (
    Number(mappedError.code) === NOT_THREAD_OWNER_CODE &&
    Number(mappedError.subCode) === NOT_THREAD_OWNER_SUBCODE
  )
}

export function mapToChannelError(rawError: unknown): ChannelError {
  if (rawError instanceof ChannelError) {
    return rawError
  }

  if (rawError instanceof InstagramException) {
    return mapApiFields(extractApiFields(rawError))
  }

  return mapApiFields(parseOriginError(rawError))
}
