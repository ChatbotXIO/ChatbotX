import type { ParsedError } from "./schemas"

export const UNKNOWN_ERROR: ParsedError = {
  message: "Unknown error.",
  code: -1,
  statusCode: -1,
  subcode: -1,
  type: "unknown",
}

export class SdkException extends Error {
  code: string | number
  httpStatusCode: number
  subCode?: string | number | null
  originError?: Error
  type?: string
  category?: string
  isRetryable?: boolean
  isPermanent?: boolean

  constructor(
    message: string,
    code: string | number = UNKNOWN_ERROR.code,
    httpStatusCode = 400,
    subCode: string | number | null = null,
    type?: string,
  ) {
    super(message)

    this.name = this.constructor.name
    this.code = code
    this.httpStatusCode = httpStatusCode
    this.subCode = subCode
    this.type = type

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, SdkException)
    }
  }

  static methodNotImplemented() {
    return new SdkException("Method is not implemented")
  }

  setOriginError(originError: Error | unknown) {
    this.originError = originError as Error

    return this
  }

  async getErrorData(): Promise<ParsedError> {
    return await Promise.resolve({
      message: this.message || UNKNOWN_ERROR.message,
      type: this.type,
      code: this.code ?? UNKNOWN_ERROR.code,
      statusCode: this.httpStatusCode ?? UNKNOWN_ERROR.statusCode,
      subcode: this.subCode ?? UNKNOWN_ERROR.subcode,
      category: this.category,
      isRetryable: this.isRetryable,
      isPermanent: this.isPermanent,
    })
  }

  getOriginError() {
    return this.originError
  }
}

export class IntegrationException extends SdkException {}

export class AuthException extends SdkException {}

/** A provider explicitly rejected supplied credentials or an OAuth request. */
export class ConnectionProviderRejectedError extends SdkException {
  /**
   * Stable, provider-specific reason (a `ConnectFailureCause`) the caller can
   * translate; the `message` is English-only and not for display.
   */
  readonly failureCause?: string

  constructor(
    message: string,
    originError?: Error | unknown,
    failureCause?: string,
  ) {
    super(message, "connectionProviderRejected", 400)
    this.failureCause = failureCause
    if (originError) {
      this.setOriginError(originError)
    }
  }
}

/**
 * Wraps an OAuth2 token-refresh failure after its refresh attempt finishes.
 *
 * The verdict is {@link AuthRefreshException.isTerminal}, set by
 * `refreshWithRetry` when the refresh error is an {@link AuthException} or
 * matches the connection's `isRevokedTokenError` (for example a revoked
 * refresh token). A terminal failure marks the connection offline; callers
 * must reconnect it. A non-terminal one is exhausted transient retries: retry
 * later, never ask for a reconnect. Callers use `isTerminalAuthFailure`, never
 * the type of `originError`.
 */
export class AuthRefreshException extends SdkException {
  /**
   * The SDK's own verdict: the refresh failed for good (an `AuthException` or
   * an error the integration's `isRevokedTokenError` recognizes), so only a
   * reconnect helps. `false` for exhausted transient retries.
   */
  readonly isTerminal: boolean

  constructor(
    message: string,
    originError?: Error | unknown,
    isTerminal = false,
  ) {
    super(message, UNKNOWN_ERROR.code, 401)
    this.isTerminal = isTerminal
    if (originError) {
      this.setOriginError(originError)
    }
  }
}

/**
 * Duck-typed 401 check shared by every REST-based marketing-integration
 * provider's `isRevokedTokenError`/`verify` catch (Mailchimp, Klaviyo,
 * MailerLite, SendGrid, Drip, ActiveCampaign, GetResponse). Each provider's
 * own API error class (`MailchimpApiError`, `DripApiError`, …) carries its
 * own `statusCode` field rather than sharing one common base, so this checks
 * the shape, not a specific class — `error instanceof X` would need one
 * import per provider for the exact same two-line check.
 */
export const isUnauthorizedStatusError = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "statusCode" in error &&
  error.statusCode === 401

/**
 * The credentials no longer work and a refresh cannot fix it: the provider
 * rejected the token again after the refresh-and-retry, or the refresh itself
 * was refused as terminal. The connection must be reconnected.
 */
export const isTerminalAuthFailure = (error: unknown): boolean =>
  error instanceof AuthException ||
  (error instanceof AuthRefreshException && error.isTerminal)
