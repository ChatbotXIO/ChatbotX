import { isHTTPError, isNetworkError, isTimeoutError } from "ky"

/**
 * TikTok answers HTTP 200 with a non-zero `code` for most failures, so a
 * failure is either this (an answer: `code` + `message` + `request_id`) or a
 * `TiktokAdsTransportError`. Neither ever carries a URL, a query string, a
 * header or a request body: `advertiser/get` sends the app secret in its query.
 */
export class TiktokAdsException extends Error {
  readonly code: number
  readonly requestId?: string

  constructor(message: string, code: number, requestId?: string) {
    super(message)
    this.name = "TiktokAdsException"
    this.code = code
    this.requestId = requestId
  }
}

const SERVER_ERROR_STATUS = 500
const RATE_LIMIT_STATUS = 429

/**
 * The request failed without a usable TikTok answer. The message names the
 * endpoint and the status only; the original error (whose message and
 * `request.url` carry the query string) is dropped, never kept as `cause`.
 */
export class TiktokAdsTransportError extends Error {
  readonly status?: number
  readonly retryable: boolean

  constructor(endpoint: string, kind: string, status?: number) {
    super(`TikTok Ads ${endpoint} failed: ${kind}`)
    this.name = "TiktokAdsTransportError"
    this.status = status
    this.retryable =
      status === undefined ||
      status >= SERVER_ERROR_STATUS ||
      status === RATE_LIMIT_STATUS
  }
}

/** Replaces whatever ky (or the runtime) threw with a sanitized error. */
export const toTiktokAdsTransportError = (
  endpoint: string,
  error: unknown,
): TiktokAdsTransportError => {
  if (isHTTPError(error)) {
    return new TiktokAdsTransportError(
      endpoint,
      `HTTP ${error.response.status}`,
      error.response.status,
    )
  }
  if (isTimeoutError(error)) {
    return new TiktokAdsTransportError(endpoint, "timeout")
  }
  if (isNetworkError(error)) {
    return new TiktokAdsTransportError(endpoint, "network error")
  }
  return new TiktokAdsTransportError(endpoint, "request error")
}

/** The request may succeed if tried again: no answer, a timeout, a 5xx or a 429. */
export const isTiktokAdsTransportError = (error: unknown): boolean =>
  error instanceof TiktokAdsTransportError && error.retryable

/**
 * What a failed Marketing API call means, from the documented return codes
 * (Appendix, Return codes v1.3:
 * https://business-api.tiktok.com/portal/docs/return-codes-appendix/v1.3, and
 * Rate limits v1.3: https://business-api.tiktok.com/portal/docs/rate-limits/v1.3).
 * Undefined for any other code. Docs only, not checked on a real account.
 * - `appThrottled`: 40100 (app limit of the endpoint: wait 5 minutes after the
 *   per-minute limit, until 00:00 UTC after the per-day one) and 40016 (app
 *   limit of the endpoint).
 * - `advertiserThrottled`: 40133 (the advertiser's limit of the path).
 * - `tokenInvalid`: 40102 (expired), 40104 (empty), 40105 (invalid): a reconnect.
 * - `requestInvalid`: 40002 ("Parameter error", an unsupported field or value):
 *   our request is wrong, so trying again never helps.
 * - `advertiserDenied`: 40001 (no permission), 40106 / 40119 (the token is not
 *   for this advertiser), 40300 / 40301 (no such advertiser).
 */
export type TiktokAdsFailureKind =
  | "appThrottled"
  | "advertiserThrottled"
  | "tokenInvalid"
  | "advertiserDenied"
  | "requestInvalid"

const FAILURE_KIND_BY_CODE: Readonly<Record<number, TiktokAdsFailureKind>> = {
  40100: "appThrottled",
  40016: "appThrottled",
  40133: "advertiserThrottled",
  40102: "tokenInvalid",
  40104: "tokenInvalid",
  40105: "tokenInvalid",
  40002: "requestInvalid",
  40001: "advertiserDenied",
  40106: "advertiserDenied",
  40119: "advertiserDenied",
  40300: "advertiserDenied",
  40301: "advertiserDenied",
}

/**
 * An answer from TikTok's own side of the call: its system error 51065 and the
 * 5xxxx range ("Retry the call", Return codes v1.3). For a write it proves
 * nothing either way (the change may or may not have been made). Docs only,
 * not checked on a real account.
 */
export const isTiktokAdsSystemError = (error: unknown): boolean =>
  error instanceof TiktokAdsException &&
  error.code >= 50_000 &&
  error.code < 60_000

export const classifyTiktokAdsFailure = (
  error: unknown,
): TiktokAdsFailureKind | undefined =>
  error instanceof TiktokAdsException
    ? FAILURE_KIND_BY_CODE[error.code]
    : undefined
