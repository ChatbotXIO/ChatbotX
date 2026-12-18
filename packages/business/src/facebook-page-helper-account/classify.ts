import type { FacebookPageHelperAccountStatus } from "@chatbotx.io/database/partials"

/**
 * Graph error codes that mean the helper's own token or session is refused.
 * Matched by code, never by category: the Messenger mapper also files any
 * uncoded or unknown `OAuthException` (code 100 "Invalid parameter" included)
 * under `AUTH_FAILED`, and that is a bad request, not a dead token.
 */
const HELPER_TOKEN_REFUSED_CODES = new Set([
  102, // Invalid API session
  190, // Access token expired or invalidated
  458, // App not installed / user not authenticated
  459, // User checkpoint required
  460, // Password changed
  463, // Access token expired
  464, // Unconfirmed user
  467, // Invalid access token
])

/**
 * Codes that slow down this user only. App-wide (4) and page-wide (32, 80001)
 * limits are left out: every helper of the page would hit them alike.
 */
const HELPER_RESTING_CODES = new Set([
  17, // User request limit reached
  368, // Temporarily blocked for policy violations
  613, // Calls to this API have exceeded the rate limit
])

/** The helper lost its role or the permission on the page. */
const HELPER_PAGE_ACCESS_LOST_CODES = new Set([
  10, // Permission denied
  492, // User has no role on the page
])
const PERMISSION_CODE_RANGE = { min: 200, max: 299 }

/**
 * What a failed Graph call says about the helper account that made it, or
 * `null` when the failure is about the request or the app/page (bad payload,
 * deleted comment, network, app or page rate limit) and another account would
 * fail the same way.
 *
 * Only these outcomes may be retried with another account: each is Facebook
 * refusing the call, so the reply was not posted.
 */
export function classifyHelperFailure(error: {
  code?: string | number
}): Exclude<FacebookPageHelperAccountStatus, "active"> | null {
  const code = Number(error.code)
  if (!Number.isInteger(code)) {
    return null
  }
  if (HELPER_TOKEN_REFUSED_CODES.has(code)) {
    return "revoked"
  }
  if (HELPER_RESTING_CODES.has(code)) {
    return "cooling"
  }
  if (
    HELPER_PAGE_ACCESS_LOST_CODES.has(code) ||
    (code >= PERMISSION_CODE_RANGE.min && code <= PERMISSION_CODE_RANGE.max)
  ) {
    return "error"
  }
  return null
}
