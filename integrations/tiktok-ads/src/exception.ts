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
