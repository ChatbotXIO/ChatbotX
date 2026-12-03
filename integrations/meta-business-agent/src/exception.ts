export type MetaBusinessAgentErrorCode =
  | "termsRequired"
  | "noAccess"
  | "notOnboarded"
  | "notFound"
  | "alreadyExists"
  | "conflict"
  | "routingSetupRequired"
  | "paymentRequired"
  | "contentRejected"
  | "invalidRequest"
  | "rateLimited"
  | "unavailable"
  | "invalidResponse"

type MetaBusinessAgentErrorRule = {
  code: MetaBusinessAgentErrorCode
  status?: number
  minStatus?: number
  detailIncludes?: string
  type?: string
}

/** Meta's `StandardError` body: `{ title, detail, status?, type? }` (+ `fbtrace_id` in practice). */
export type MetaBusinessAgentErrorSource = {
  httpStatusCode: number
  title?: string
  detail?: string
  /** Machine-readable error kind, e.g. `contentRejected`. */
  type?: string
  fbtraceId?: string
  retryAfterSeconds?: number
}

type StandardErrorBody = {
  title?: unknown
  detail?: unknown
  type?: unknown
  fbtrace_id?: unknown
}

type KyHttpErrorShape = {
  response: { status: number; headers?: Headers }
  data?: unknown
}

const TRACE_ID_HEADER = "x-fb-request-id"
const RETRY_AFTER_HEADER = "retry-after"
const SERVER_ERROR_MIN_STATUS = 500

/**
 * Ordered: the first matching rule wins.
 *
 * Not matched here, by design:
 * - `paymentRequired`: Meta documents the cause (`ai_audience: EVERYONE` needs a
 *   payment method) but no status or text, so there is no rule until staging
 *   records a real response.
 * - review-required: Meta documents no text either. A settings PUT answered
 *   with 409 means review-required, so the business layer maps `conflict` to it
 *   by operation instead of this table guessing.
 */
export const META_BUSINESS_AGENT_ERROR_RULES: readonly MetaBusinessAgentErrorRule[] =
  [
    { code: "termsRequired", status: 403, detailIncludes: "Terms of Service" },
    { code: "noAccess", status: 401 },
    { code: "noAccess", status: 403 },
    {
      code: "routingSetupRequired",
      detailIncludes: "Conversation routing setup required",
    },
    { code: "notOnboarded", status: 400, detailIncludes: "Finish onboarding" },
    { code: "notFound", status: 404 },
    { code: "alreadyExists", status: 409, detailIncludes: "already exists" },
    { code: "conflict", status: 409 },
    { code: "rateLimited", status: 429 },
    { code: "unavailable", minStatus: SERVER_ERROR_MIN_STATUS },
    { code: "contentRejected", status: 400, type: "contentRejected" },
    { code: "invalidRequest", minStatus: 400 },
  ]

const FALLBACK_HTTP_STATUS = 502
const FALLBACK_CODE: MetaBusinessAgentErrorCode = "unavailable"

const asText = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined

const isKyHttpError = (value: unknown): value is KyHttpErrorShape => {
  const candidate = value as { response?: { status?: unknown } } | null
  return typeof candidate?.response?.status === "number"
}

const matchesRule = (
  rule: MetaBusinessAgentErrorRule,
  source: MetaBusinessAgentErrorSource,
): boolean =>
  (rule.status === undefined || rule.status === source.httpStatusCode) &&
  (rule.minStatus === undefined || source.httpStatusCode >= rule.minStatus) &&
  (rule.type === undefined || rule.type === source.type) &&
  (rule.detailIncludes === undefined ||
    (source.detail?.includes(rule.detailIncludes) ?? false))

export const classifyMetaBusinessAgentError = (
  source: MetaBusinessAgentErrorSource,
): MetaBusinessAgentErrorCode =>
  META_BUSINESS_AGENT_ERROR_RULES.find((rule) => matchesRule(rule, source))
    ?.code ?? FALLBACK_CODE

const WHOLE_SECONDS = /^\d+$/

/** Only a whole number of seconds; Meta documents no Retry-After, so a date form is ignored. */
const parseRetryAfterSeconds = (value: string | null | undefined) =>
  value && WHOLE_SECONDS.test(value.trim()) ? Number(value) : undefined

/** Reads an error thrown by ky; anything that is not an HTTP answer has no status. */
export const parseMetaBusinessAgentError = (
  originError: unknown,
): MetaBusinessAgentErrorSource => {
  if (!isKyHttpError(originError)) {
    return {
      httpStatusCode: FALLBACK_HTTP_STATUS,
      detail: originError instanceof Error ? originError.message : undefined,
    }
  }
  const body =
    typeof originError.data === "object" && originError.data !== null
      ? (originError.data as StandardErrorBody)
      : undefined
  const { headers } = originError.response
  return {
    httpStatusCode: originError.response.status,
    title: asText(body?.title),
    detail: asText(body?.detail),
    type: asText(body?.type),
    // A body-less 5xx/429 still carries the request id in a header.
    fbtraceId:
      asText(body?.fbtrace_id) ?? asText(headers?.get(TRACE_ID_HEADER)),
    retryAfterSeconds: parseRetryAfterSeconds(headers?.get(RETRY_AFTER_HEADER)),
  }
}

export class MetaBusinessAgentException extends Error {
  readonly httpStatusCode: number
  readonly code: MetaBusinessAgentErrorCode
  readonly title?: string
  readonly detail?: string
  readonly type?: string
  readonly fbTraceId?: string
  readonly retryAfterSeconds?: number
  /**
   * True when the write may or may not have been applied: no HTTP answer at
   * all (timeout, dropped connection, unreadable 2xx body) or a 5xx. A caller
   * must reconcile instead of repeating it. The exception is a connection
   * that was never made (refused, unresolvable host): nothing was sent, so
   * this is false.
   */
  readonly outcomeUnknown: boolean

  constructor(
    source: MetaBusinessAgentErrorSource,
    options: {
      code?: MetaBusinessAgentErrorCode
      outcomeUnknown?: boolean
    } = {},
  ) {
    super(source.detail ?? source.title ?? "Meta Business Agent call failed")
    this.name = "MetaBusinessAgentException"
    this.httpStatusCode = source.httpStatusCode
    this.code = options.code ?? classifyMetaBusinessAgentError(source)
    this.title = source.title
    this.detail = source.detail
    this.type = source.type
    this.fbTraceId = source.fbtraceId
    this.retryAfterSeconds = source.retryAfterSeconds
    this.outcomeUnknown =
      options.outcomeUnknown ?? source.httpStatusCode >= SERVER_ERROR_MIN_STATUS
  }
}

/** Socket errors raised before any byte left: the request was provably never applied. */
const NEVER_SENT_ERROR_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
])

/** ky wraps undici's error, which wraps the socket error: look a few levels down. */
const MAX_CAUSE_DEPTH = 3

const isNeverSent = (originError: unknown): boolean => {
  let current: unknown = originError
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    const { code, cause } = (current ?? {}) as {
      code?: unknown
      cause?: unknown
    }
    if (typeof code === "string" && NEVER_SENT_ERROR_CODES.has(code)) {
      return true
    }
    if (cause === undefined) {
      return false
    }
    current = cause
  }
  return false
}

/**
 * Wraps a ky failure: no HTTP answer is outcome-unknown (unless the connection
 * was never made); a 5xx is too (see the exception).
 */
export const toMetaBusinessAgentException = (
  originError: unknown,
): MetaBusinessAgentException => {
  if (originError instanceof MetaBusinessAgentException) {
    return originError
  }
  return new MetaBusinessAgentException(
    parseMetaBusinessAgentError(originError),
    {
      outcomeUnknown: isKyHttpError(originError)
        ? undefined
        : !isNeverSent(originError),
    },
  )
}
