import { SdkException, UNKNOWN_ERROR } from "@chatbotx.io/sdk"
import { formatGraphError } from "@chatbotx.io/utils/graph-error"
import { type HTTPError, isHTTPError, isNetworkError, isTimeoutError } from "ky"
import { z } from "zod"
import { facebookAdsLogger } from "./logger"

const FALLBACK_HTTP_STATUS = 400

type GraphErrorBody = {
  error?: {
    code?: number
    type?: string
    message?: string
    error_user_title?: string
    error_user_msg?: string
    error_subcode?: number | string
    fbtrace_id?: string
  }
}

function asObject<T>(value: unknown): T | undefined {
  return typeof value === "object" && value !== null ? (value as T) : undefined
}

const BUSINESS_USE_CASE_USAGE_HEADER = "x-business-use-case-usage"
const SECONDS_PER_MINUTE = 60

const usageEntrySchema = z.object({
  type: z.string().optional(),
  estimated_time_to_regain_access: z.number().optional(),
})
// { "<ad account id>": [{ type, call_count, ..., estimated_time_to_regain_access }] }
const businessUseCaseUsageSchema = z.record(
  z.string(),
  z.array(usageEntrySchema),
)

// Usage entries are per business use case; only the throttled one matters.
// Codes with no documented header `type` fall back to the max of all entries.
export type AdsBusinessUseCase =
  | "ads_insights"
  | "ads_management"
  | "custom_audience"

const USAGE_TYPE_BY_THROTTLE_CODE: Readonly<
  Record<number, AdsBusinessUseCase>
> = {
  80000: "ads_insights",
  80004: "ads_management",
  80003: "custom_audience",
}

/** The business use case whose limit a throttle answer hit, when its Graph code says (else `undefined`). */
export function throttleUseCaseOf(
  error: unknown,
): AdsBusinessUseCase | undefined {
  return error instanceof FacebookAdsException
    ? USAGE_TYPE_BY_THROTTLE_CODE[Number(error.code)]
    : undefined
}

/** Longest wait (seconds) Meta asks for, in minutes on the wire: over the entries of the throttled use case when known, else over all. */
function parseRetryAfterSeconds(
  header: string | undefined,
  code: string | number,
): number | undefined {
  if (header === undefined) {
    return
  }
  let json: unknown
  try {
    json = JSON.parse(header)
  } catch {
    return
  }
  const parsed = businessUseCaseUsageSchema.safeParse(json)
  if (!parsed.success) {
    return
  }
  const entries = Object.values(parsed.data).flat()
  const usageType = USAGE_TYPE_BY_THROTTLE_CODE[Number(code)]
  const matching = entries.filter((entry) => entry.type === usageType)
  const minutes = (matching.length > 0 ? matching : entries)
    .map((entry) => entry.estimated_time_to_regain_access)
    .filter((value): value is number => value !== undefined && value > 0)
  return minutes.length > 0
    ? Math.max(...minutes) * SECONDS_PER_MINUTE
    : undefined
}

export class FacebookAdsException extends SdkException {
  /** Seconds Meta says to wait (`estimated_time_to_regain_access`, max over the throttled use case's usage entries, else over all entries). */
  retryAfterSeconds?: number

  constructor(
    message: string,
    httpStatusCode: number = FALLBACK_HTTP_STATUS,
    code: string | number = "facebookAdsError",
    subCode?: string | number | null,
    type?: string,
    originError?: unknown,
  ) {
    super(message, code, httpStatusCode, subCode, type)
    if (originError !== undefined) {
      this.setOriginError(originError)
    }
  }
}

/**
 * The numeric Graph API error code of a failed call, if the error carries one
 * (e.g. 190 = expired/invalidated token).
 */
export function getGraphErrorCode(error: unknown): number | undefined {
  if (error instanceof FacebookAdsException && typeof error.code === "number") {
    return error.code
  }
  return
}

const HTTP_REQUEST_TIMEOUT = 408
const HTTP_TOO_MANY_REQUESTS = 429

/**
 * True for failures where no usable Graph answer arrived: a timeout / network
 * error (tagged by `rescue`), an HTTP 5xx, a 408 that is still answering
 * after ky's own retries, or a 429 (ky retries it for ordinary reads; bulk
 * reporting reads skip that and the caller's throttle gate decides when to try
 * again). These are worth retrying and are never a
 * reason to give up for good.
 */
export function isGraphTransportError(error: unknown): boolean {
  return (
    error instanceof FacebookAdsException &&
    (error.type === "network" ||
      error.httpStatusCode >= 500 ||
      error.httpStatusCode === HTTP_REQUEST_TIMEOUT ||
      error.httpStatusCode === HTTP_TOO_MANY_REQUESTS)
  )
}

const TOKEN_QUERY_PARAM = /\b(access_token|appsecret_proof)=[^&\s"'<>)]*/gi
/** A bare Meta access token (they start with `EAA`) or a bearer credential anywhere in a text. */
const BARE_META_TOKEN = /\bEAA[A-Za-z0-9]{20,}/g
const BEARER_CREDENTIAL = /\b(Bearer)\s+[A-Za-z0-9._~+/|-]+=*/gi

/**
 * ky puts the full request URL (including `access_token=...`) in the message
 * of timeout / network errors. Redact token-bearing query params from every
 * message `rescue` passes on, since it reaches logs and the browser.
 */
export function redactTokens(message: string): string {
  return message
    .replace(TOKEN_QUERY_PARAM, "$1=[REDACTED]")
    .replace(BARE_META_TOKEN, "[REDACTED]")
    .replace(BEARER_CREDENTIAL, "$1 [REDACTED]")
}

/** A paged read stopped between two requests because the caller's `shouldStop` said so; nothing partial is returned. */
export class GraphReadStoppedError extends Error {
  constructor() {
    super("Graph read stopped before the next request")
    this.name = "GraphReadStoppedError"
  }
}

/** A short error code such as `invalid_token` or `OAuthException`: safe to log, unlike free text. */
const ERROR_CODE_TEXT = /^[A-Za-z_]{1,40}$/
/** A trace id: letters, digits, `_` and `-` only. */
const TRACE_ID_TEXT = /^[A-Za-z0-9_-]{1,64}$/
/** `error="invalid_token"` in a standard `WWW-Authenticate` header. */
const AUTH_ERROR_PARAM = /(?:^|[\s,])error="([A-Za-z_]{1,40})"/
/** Meta's own form: `OAuth "Facebook Platform" "invalid_token" "…"`; the code is the second quoted value. */
const META_AUTH_HEADER = /^OAuth\s+"Facebook Platform"\s+"([A-Za-z_]{1,40})"/

const errorCodeOf = (value: unknown): string | undefined =>
  typeof value === "string" && ERROR_CODE_TEXT.test(value) ? value : undefined

const traceIdOf = (value: unknown): string | undefined =>
  typeof value === "string" && TRACE_ID_TEXT.test(value) ? value : undefined

/** The media type of a `Content-Type` header, without its parameters. */
const MEDIA_TYPE = /^[A-Za-z0-9.+-]{1,40}\/[A-Za-z0-9.+-]{1,60}$/

const mediaTypeOf = (header: string | null): string | undefined => {
  const mediaType = header?.split(";")[0]?.trim()
  return mediaType && MEDIA_TYPE.test(mediaType) ? mediaType : undefined
}

/** A Graph code or subcode: a whole number, or nothing. */
const numericCodeOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : undefined

const authErrorOf = (header: string | null): string | undefined =>
  header
    ? (META_AUTH_HEADER.exec(header)?.[1] ?? AUTH_ERROR_PARAM.exec(header)?.[1])
    : undefined

/**
 * The only parts of a failed response that may reach the logs: identifiers,
 * never free text. A Graph message or a body can hold a customer's email,
 * phone or a secret no pattern catches, so neither is logged. Meta support
 * can look a failure up by its trace id.
 */
function safeResponseFields(error: HTTPError): Record<string, unknown> {
  const body = asObject<GraphErrorBody>(error.data)
  const graph = asObject<NonNullable<GraphErrorBody["error"]>>(body?.error)
  const headers = error.response.headers
  return {
    graphCode: numericCodeOf(graph?.code),
    graphSubcode: numericCodeOf(graph?.error_subcode),
    graphType: errorCodeOf(graph?.type),
    fbtraceId:
      traceIdOf(graph?.fbtrace_id) ?? traceIdOf(headers.get("x-fb-trace-id")),
    errorCode: errorCodeOf(body?.error),
    authError: authErrorOf(headers.get("www-authenticate")),
    contentType: mediaTypeOf(headers.get("content-type")),
    bodyLength: typeof error.data === "string" ? error.data.length : undefined,
  }
}

/** Wraps an async Graph API call with standardized error handling. */
export const rescue = async <T>(
  endpoint: string,
  fn: () => Promise<T>,
): Promise<T> => {
  try {
    return await fn()
  } catch (error) {
    // An expected stop, not a failed call: nothing to log.
    if (error instanceof GraphReadStoppedError) {
      throw error
    }
    // Never pass Ky's raw HTTPError to Pino: its enumerable options can include
    // the JSON request body and therefore the Meta access token. Log only the
    // safe, structured fields below.
    facebookAdsLogger.error(
      {
        endpoint,
        status: isHTTPError(error) ? error.response.status : undefined,
        ...(isHTTPError(error) ? safeResponseFields(error) : {}),
      },
      "Facebook Ads API call failed",
    )

    if (error instanceof FacebookAdsException) {
      throw error
    }

    if (isHTTPError(error)) {
      const err = asObject<GraphErrorBody>(error.data)?.error
      const exception = new FacebookAdsException(
        redactTokens(formatGraphError(err) ?? UNKNOWN_ERROR.message),
        error.response.status,
        err?.code ?? "facebookAdsError",
        err?.error_subcode,
        err?.type,
      )
      exception.retryAfterSeconds = parseRetryAfterSeconds(
        error.response.headers.get(BUSINESS_USE_CASE_USAGE_HEADER) ?? undefined,
        exception.code,
      )
      throw exception
    }

    throw new FacebookAdsException(
      redactTokens(
        error instanceof Error ? error.message : UNKNOWN_ERROR.message,
      ),
      FALLBACK_HTTP_STATUS,
      "facebookAdsError",
      undefined,
      // ky wraps DNS / connection failures in `NetworkError`; a bare `TypeError`
      // is what `fetch` throws on a runtime ky does not recognise.
      isTimeoutError(error) ||
        isNetworkError(error) ||
        error instanceof TypeError
        ? "network"
        : undefined,
    )
  }
}

export type AdsProviderErrorCategory =
  | "tokenInvalid"
  | "accountThrottled"
  | "appThrottled"
  | "permissionMissing"
  | "dataTooLarge"
  | "invalidRequest"
  | "providerUnavailable"

const PERMISSION_CODE_FIRST = 200
const PERMISSION_CODE_LAST = 299

// Keys are `code/subcode` (exact) or `code` (any subcode); the exact key wins.
// Meta's error reference lists 10 ("API Permission Denied") and 200-299 ("API
// Permission (Multiple)"): both are a permission that was not granted or was
// removed, so both are `permissionMissing` (never retried on their own). Code 4 maps to appThrottled for every subcode (1504022 and
// 1504039 included).
const ERROR_CATEGORY_BY_KEY: Readonly<
  Record<string, AdsProviderErrorCategory>
> = {
  "190": "tokenInvalid",
  "102": "tokenInvalid",
  "80000": "accountThrottled",
  "80003": "accountThrottled",
  "80004": "accountThrottled",
  "80014": "accountThrottled",
  "17": "accountThrottled",
  "613": "accountThrottled",
  // The `100/33`, `100/1487534` keys below are NOT in the error reference (docs only, not checked on a real
  // account); `100/1504018` and `2/1504038` are Insights errors.
  "100/33": "permissionMissing",
  "4": "appThrottled",
  // Meta: "Permission not granted or removed" (Graph API error handling): the grant is gone, so it is never retried by itself.
  "10": "permissionMissing",
  "100/1487534": "dataTooLarge",
  // Meta's error reference: 1 "API Unknown" and 2 "API Service" are temporary issues; the exact keys above
  // (`2/1504038`, an Insights timeout) win for their own subcode.
  "1": "providerUnavailable",
  "2": "providerUnavailable",
  // Insights timeouts: "Your request timed out. Try a smaller date range, fetch less data" (Meta's Insights error codes).
  "100/1504018": "dataTooLarge",
  "2/1504038": "dataTooLarge",
  ...Object.fromEntries(
    Array.from(
      { length: PERMISSION_CODE_LAST - PERMISSION_CODE_FIRST + 1 },
      (_, index) => [
        String(PERMISSION_CODE_FIRST + index),
        "permissionMissing",
      ],
    ),
  ),
}

/** Sorts a failed Ads call into a category callers can act on, plus Meta's wait hint when it sent one. */
export function classifyAdsProviderError(error: unknown): {
  category: AdsProviderErrorCategory
  retryAfterSeconds?: number
} {
  if (!(error instanceof FacebookAdsException)) {
    return { category: "invalidRequest" }
  }
  const byGraphCode =
    ERROR_CATEGORY_BY_KEY[`${error.code}/${error.subCode}`] ??
    ERROR_CATEGORY_BY_KEY[String(error.code)]
  // A Graph code wins over transport status: Meta can answer a throttle with 429.
  const category =
    byGraphCode ??
    (isGraphTransportError(error) ? "providerUnavailable" : "invalidRequest")
  return {
    category,
    ...(error.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: error.retryAfterSeconds }),
  }
}
