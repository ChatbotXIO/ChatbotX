// Generic, reusable log-safety helpers: redact secrets by key name and cap
// oversized text. Use these anywhere in the system that dumps data for
// debugging (webhook bodies, AI payloads, integration responses, …) so a
// diagnostic line can never leak a secret or flood the log with a giant line.
// No domain- or channel-specific knowledge lives here — extend SENSITIVE_KEYS
// once and every caller benefits.

export const DEFAULT_MAX_LOG_CHARS = 16_000

// Bounds recursion so a hostile or pathological deeply nested value cannot
// overflow the call stack; the subtree beyond it is dropped, never leaked raw.
const MAX_REDACT_DEPTH = 64

// Redact by sensitive KEY NAME (exact, case-insensitive).
const SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  "access_token",
  // The camelCase names of the same secrets in API request bodies.
  "accesstoken",
  "appsecret",
  "clientsecret",
  "input_token",
  "appsecret_proof",
  "refresh_token",
  "auth_token",
  "id_token",
  "verify_token",
  "token",
  "client_secret",
  "app_secret",
  "secret",
  "secret_key",
  "private_key",
  "password",
  "signature",
  "api_key",
  "apikey",
  "authorization",
  "sdp",
])

// Sensitive query-string params whose VALUE must be scrubbed even when embedded
// inside a URL string (e.g. a Graph request URL captured on an HTTP error),
// where the key-name redaction below cannot see it. Matches `?token=` / `&token=`
// up to the next delimiter, case-insensitively.
const SENSITIVE_QUERY_PARAMS = [
  "access_token",
  "input_token",
  "appsecret_proof",
  "refresh_token",
  "fb_exchange_token",
  "auth_token",
  "id_token",
  "client_secret",
  "app_secret",
  "signature",
  "api_key",
  "apikey",
  "key",
  // One-time login tickets and session ids handed over in URLs.
  "ticket",
  "verify_ticket",
  "sessionid",
  "session_id",
]
const SENSITIVE_QUERY_RE = new RegExp(
  `([?&](?:${SENSITIVE_QUERY_PARAMS.join("|")})=)[^&#\\s"']+`,
  "gi",
)

// The `user:password@` of a URL (a proxy URL, a database URL) embedded in a
// string: the credentials, never the scheme or host. Anchored on `://`, so
// whatever is glued before the scheme cannot hide it, and no length cap lets
// long credentials through. Linear on any input: a match starts only at
// `://`, and the credentials exclude `/`, so one scan never runs past the
// next `://`.
const URL_USERINFO_RE = /(:\/\/)[^\s/?#@"']+@/g

/** Redact the value of any sensitive query param, and URL credentials, embedded in a string. */
export const scrubSecretsInString = (value: string): string =>
  value
    .replace(SENSITIVE_QUERY_RE, "$1[redacted]")
    .replace(URL_USERINFO_RE, "$1[redacted]@")

const QUERY_PARAMS_OMITTED = "[query params omitted]"

/** A database driver error that carries the failed statement's bound values (`DrizzleQueryError`: `query` + `params`). */
const isQueryErrorLike = (
  value: unknown,
): value is { query: string; params: unknown } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { query?: unknown }).query === "string" &&
  "params" in value

/**
 * The bound values of every database query error in an error's `cause` chain,
 * as the text such an error splices into its message (`Failed query: …\nparams:
 * a,b`). A statement's parameters are the data itself (a rotated secret, a
 * whole auth JSON); once flattened into a string no key-name redaction can
 * recognize them, so they are cut out by value.
 */
export const collectQueryParamTexts = (err: unknown): string[] => {
  const texts: string[] = []
  let current: unknown = err
  for (let depth = 0; depth < MAX_REDACT_DEPTH; depth++) {
    if (typeof current !== "object" || current === null) {
      break
    }
    if (isQueryErrorLike(current) && current.params != null) {
      const text = Array.isArray(current.params)
        ? current.params.join(",")
        : String(current.params)
      if (text) {
        texts.push(text)
      }
    }
    current = (current as { cause?: unknown }).cause
  }
  return texts
}

/** The exact text Drizzle splices after the statement: `\nparams: a,b`. Cutting only this suffix leaves `$1` and stack positions alone. */
const cutOut = (text: string, queryParams: readonly string[]): string =>
  queryParams.reduce(
    (out, secret) =>
      out
        .split(`\nparams: ${secret}`)
        .join(`\nparams: ${QUERY_PARAMS_OMITTED}`),
    text,
  )

const TEXT_KEYS = new Set(["message", "stack"])

// Primitives never recurse, so the depth guard applies only to arrays/objects.
const redactAtDepth = (
  value: unknown,
  depth: number,
  queryParams: readonly string[],
  key?: string,
): unknown => {
  if (typeof value === "string") {
    return scrubSecretsInString(
      key !== undefined && TEXT_KEYS.has(key)
        ? cutOut(value, queryParams)
        : value,
    )
  }
  if (value === null || typeof value !== "object") {
    return value
  }
  if (depth >= MAX_REDACT_DEPTH) {
    return "[omitted: too deeply nested]"
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactAtDepth(item, depth + 1, queryParams))
  }
  const dropParams = queryParams.length > 0 && isQueryErrorLike(value)
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([name]) => !(dropParams && name === "params"))
      .map(([name, item]) =>
        SENSITIVE_KEYS.has(name.toLowerCase())
          ? [name, "[redacted]"]
          : [name, redactAtDepth(item, depth + 1, queryParams, name)],
      ),
  )
}

/**
 * Recursively replace the value of any sensitive-named key with "[redacted]",
 * returning a NEW structure (never mutates the input). Works on any JSON-like
 * value; primitives pass through untouched; recursion is depth-bounded so a
 * deeply nested value cannot overflow the stack.
 *
 * `queryParams` (from `collectQueryParamTexts` on the source error) are the
 * bound values of database query errors: the `params` field of such an error
 * is dropped and their text is cut out of every `message`/`stack`, where pino
 * folds a cause's message into the outer one. The statement keeps its `$1`
 * placeholders, so it stays useful.
 */
export const redactSecrets = (
  value: unknown,
  queryParams: readonly string[] = [],
): unknown => redactAtDepth(value, 0, queryParams)

/** `err.message` safe to log: the bound values of a query error in its cause chain are cut out. */
export const errorMessageForLog = (err: Error): string =>
  cutOut(err.message, collectQueryParamTexts(err))

/**
 * Turn any thrown value into a log-safe shape: `name` + a secret-scrubbed
 * `message` and `stack`. It deliberately drops nested `request`/`response`/
 * `originError` fields (an HTTP client error carries the request URL there,
 * which for Graph calls includes `access_token` in the query string) rather
 * than trusting a recursive walk to reach every getter. Use it whenever an
 * integration/HTTP error is logged, so a credential can never reach the logs.
 * The underlying channel error code/status is already recorded, sanitized, at
 * the HTTP-client layer.
 */
export const toLogSafeError = (
  err: unknown,
): { message: string; name: string; stack?: string } => {
  if (err instanceof Error) {
    const queryParams = collectQueryParamTexts(err)
    return {
      name: err.name,
      message: scrubSecretsInString(cutOut(err.message, queryParams)),
      ...(err.stack
        ? { stack: scrubSecretsInString(cutOut(err.stack, queryParams)) }
        : {}),
    }
  }
  return { name: "NonError", message: scrubSecretsInString(String(err)) }
}

/**
 * Cap a string to `maxChars`, appending a truncation marker, without splitting
 * a trailing UTF-16 surrogate pair (log payloads are often emoji-heavy).
 */
export const capText = (
  text: string,
  maxChars: number = DEFAULT_MAX_LOG_CHARS,
): string => {
  if (text.length <= maxChars) {
    return text
  }
  const lastCharCode = text.charCodeAt(maxChars - 1)
  const endsOnHighSurrogate = lastCharCode >= 0xd8_00 && lastCharCode <= 0xdb_ff
  const end = endsOnHighSurrogate ? maxChars - 1 : maxChars
  return `${text.slice(0, end)}…[truncated ${text.length - end} chars]`
}
