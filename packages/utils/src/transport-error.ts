/**
 * How a failed HTTP request relates to the server having received it. One rule for
 * every client that sends something that must not be sent twice.
 *
 * - `answered`: the server replied (an HTTP status is on the error), or the value is
 *   not an error at all: a definite "not accepted", never a doubt.
 * - `notSent`: the failure happened while connecting (DNS, refused, unreachable, TLS
 *   certificate, connect timeout): no request reached the server, so it is safe to
 *   send again.
 * - `unknown`: anything else without an answer (a reset or timeout after the
 *   connection, an abort, an unreadable 2xx body): the server may have the request.
 *
 * - `local` (`classifyProviderFailure` only): the value is not an error of the
 *   provider's client at all (a database error, a bug in our own code). Nothing is
 *   known about the server; if it was thrown before the request started, no request
 *   was sent.
 *
 * One `cause` hop is unwrapped, because fetch/undici surface a socket error as a
 * `TypeError("fetch failed")` whose `cause` carries the real code.
 */
export type TransportFailure = "answered" | "notSent" | "unknown" | "local"

/** Error codes that can only happen before any request was sent. */
export const NOT_SENT_ERROR_CODES: ReadonlySet<string> = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
])

/**
 * Codes that mean "not sent" only when the connect step failed: a route can also vanish
 * mid-request (EHOSTUNREACH / ENETUNREACH on an established connection), and then the
 * server may have the request.
 */
export const NOT_SENT_WHEN_CONNECTING_CODES: ReadonlySet<string> = new Set([
  "EHOSTUNREACH",
  "ENETUNREACH",
])

const causeOf = (value: unknown): unknown =>
  typeof value === "object" && value !== null && "cause" in value
    ? value.cause
    : undefined

const hasHttpStatus = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  "response" in value &&
  typeof value.response === "object" &&
  value.response !== null &&
  "status" in value.response &&
  typeof value.response.status === "number"

const failedWhileConnecting = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  (("syscall" in value && value.syscall === "connect") ||
    ("name" in value && value.name === "ConnectTimeoutError"))

const codeOf = (value: unknown): string | undefined =>
  typeof value === "object" &&
  value !== null &&
  "code" in value &&
  typeof value.code === "string"
    ? value.code
    : undefined

export function classifyTransportFailure(origin: unknown): TransportFailure {
  const inner = causeOf(origin)
  if (hasHttpStatus(origin) || hasHttpStatus(inner)) {
    return "answered"
  }
  for (const candidate of [origin, inner]) {
    const code = codeOf(candidate)
    if (
      code !== undefined &&
      (NOT_SENT_ERROR_CODES.has(code) ||
        (NOT_SENT_WHEN_CONNECTING_CODES.has(code) &&
          failedWhileConnecting(candidate)))
    ) {
      return "notSent"
    }
  }

  return origin instanceof Error ? "unknown" : "answered"
}

/**
 * `classifyTransportFailure` for the error a provider client throws: an error of
 * `ProviderError` carries the transport failure as `getOriginError()`; any other
 * value did not come from the provider's client, so it is `local`.
 */
export const classifyProviderFailure = <
  ProviderError extends { getOriginError(): unknown },
>(
  error: unknown,
  providerErrorClass: abstract new (...args: never[]) => ProviderError,
): TransportFailure =>
  error instanceof providerErrorClass
    ? classifyTransportFailure(error.getOriginError())
    : "local"
