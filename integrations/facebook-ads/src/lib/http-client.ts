import ky, { type KyInstance, replaceOption } from "ky"
import { GRAPH_API_URL } from "../constants"
import { facebookAdsLogger } from "../logger"

type RequestOptions = {
  headers?: Record<string, string>
  searchParams?: Record<string, string>
  json?: unknown
}

/**
 * Control of the physical attempts of one GET, for bulk sync reads: every
 * attempt is announced to `onAttempt` BEFORE it is sent (the first one and each
 * retry), and it may refuse by throwing; `retryTransient: false` turns off the
 * client's own 5xx/timeout retries so the caller's scheduler decides when to ask
 * again (and charges that attempt itself).
 */
export type GraphAttemptControl = {
  onAttempt?: () => Promise<void>
  retryTransient?: boolean
}

type GetOptions = RequestOptions & {
  /**
   * Default true: a GET answered 429 is retried. Bulk reporting reads pass false
   * so a throttled account is not hit again; the caller's throttle gate decides.
   */
  retryRateLimited?: boolean
  attempts?: GraphAttemptControl
}

const RETRY_STATUS_CODES = [408, 429, 500, 502, 503, 504]
const RETRY_STATUS_CODES_WITHOUT_429 = RETRY_STATUS_CODES.filter(
  (status) => status !== 429,
)

/** Safe diagnostic fields only; creative payloads may contain user-provided PII. */
const WIRE_DEBUG_FIELD_NAMES = new Set([
  "adset_id",
  "buying_type",
  "campaign_id",
  "daily_budget",
  "destination_type",
  "name",
  "objective",
  "special_ad_categories",
  "special_ad_category_country",
  "status",
])

/**
 * Opt-in wire debug for the Meta write path — set `FACEBOOK_ADS_WIRE_DEBUG=1`
 * to log a POST's route and safe diagnostic fields (for example
 * `special_ad_categories`) when diagnosing a `#100`. Logs from the plain request
 * object at the CALL SITE, before the request is built.
 *
 * IMPORTANT: this deliberately never reads the outgoing `Request` body stream.
 * The previous version cloned the request and read its body inside a ky
 * `beforeRequest` hook — harmless on raw undici, but under Next.js's patched
 * `fetch` that body read left the request Meta actually received EMPTY, so Meta
 * reported the (correctly-supplied) `special_ad_categories` as missing
 * (`(#100) … is required`). Reading only the plain object here can never disturb
 * the request. Credentials and creative payloads (possible PII) are excluded.
 */
function logWireDebug(url: string, body: Record<string, unknown>): void {
  if (process.env.FACEBOOK_ADS_WIRE_DEBUG !== "1") {
    return
  }
  const fields: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(body)) {
    if (WIRE_DEBUG_FIELD_NAMES.has(key)) {
      fields[key] = value
    }
  }
  facebookAdsLogger.warn(
    { body: fields, fieldNames: Object.keys(body), url },
    "[FB-WIRE]",
  )
}

/**
 * ky always calls `fetch` with a `Request` object. Next.js patches global
 * `fetch` (`next/dist/server/lib/patch-fetch`) and, for a Request input,
 * rebuilds it from `reqInput._ogBody || reqInput.body`. A Request that Next
 * itself created carries `_ogBody`; one ky created does NOT, so Next falls back
 * to `reqInput.body` — a consumed/locked `ReadableStream` — and the request Meta
 * receives has an EMPTY body, so it rejects the (correctly-supplied)
 * `special_ad_categories` with `(#100) … is required`.
 *
 * Fix: tag the call with `next.internal`. Next's patched fetcher short-circuits
 * `if (init?.next?.internal === true) return originFetch(input, init)` before any
 * of its Request-reconstruction / caching logic, delegating straight to the
 * original `fetch`, which sends the intact body. Outside Next there is no patch
 * and the flag is ignored, so this is a no-op everywhere else. We also never
 * want Next to cache these external Graph API writes.
 */
function nextSafeFetch(
  input: Request | string | URL,
  init?: RequestInit,
): Promise<Response> {
  return globalThis.fetch(input, {
    ...init,
    // `next` is Next.js-specific and absent from the DOM `RequestInit` type.
    next: { internal: true },
  } as RequestInit)
}

function buildRetryOptions(input: {
  retryRateLimited: boolean
  retryTransient: boolean
}) {
  if (!input.retryTransient) {
    return { retry: { limit: 0 } }
  }
  if (input.retryRateLimited) {
    return {}
  }
  // ky deep-merges arrays, so the instance list is replaced rather than extended.
  return {
    retry: { statusCodes: replaceOption(RETRY_STATUS_CODES_WITHOUT_429) },
  }
}

/** ky's per-attempt time to the response headers; reading the body is not bounded by it. */
export const GRAPH_REQUEST_TIMEOUT_MS = 30_000

class FacebookAdsHttpClient {
  private readonly client: KyInstance

  constructor() {
    this.client = ky.create({
      baseUrl: GRAPH_API_URL,
      fetch: nextSafeFetch,
      timeout: GRAPH_REQUEST_TIMEOUT_MS,
      retry: {
        limit: 3,
        methods: ["get"],
        statusCodes: RETRY_STATUS_CODES,
        backoffLimit: 1000,
      },
    })
  }

  get<T>(
    url: string,
    { retryRateLimited = true, attempts, ...options }: GetOptions = {},
  ): Promise<T> {
    const onAttempt = attempts?.onAttempt
    const hooks = onAttempt
      ? {
          beforeRequest: [async () => await onAttempt()],
          beforeRetry: [async () => await onAttempt()],
        }
      : undefined
    // ky deep-merges arrays, so the instance list is replaced rather than extended.
    const retry = buildRetryOptions({
      retryRateLimited,
      retryTransient: attempts?.retryTransient ?? true,
    })
    return this.client
      .get(url, { ...options, ...retry, ...(hooks ? { hooks } : {}) })
      .json<T>()
  }

  post<T>(url: string, options?: RequestOptions): Promise<T> {
    return this.client.post(url, options).json<T>()
  }

  /**
   * JSON POST for Graph metadata writes (campaign / ad set / creative / ad
   * create + status). Verified against Meta v23 (FB-WIRE diagnosis + a live
   * `act_.../campaigns` create): a native JSON body with `special_ad_categories`
   * as a real array is accepted. Multipart (`postForm`) stays reserved for the
   * binary `/adimages` and `/advideos` uploads.
   */
  postJsonFields<T>(url: string, body: Record<string, unknown>): Promise<T> {
    logWireDebug(url, body)
    return this.client.post(url, { json: body }).json<T>()
  }

  /**
   * `multipart/form-data` POST — the transport Meta's Marketing API docs use
   * for every write (`-F` in every reference `curl`). ky sets the correct
   * multipart Content-Type + boundary automatically from a native `FormData`
   * body, and `timeout: false` matches the media-upload path that Meta reliably
   * accepts (a finite timeout wraps the request in a way that can drop a
   * streamed `FormData` body on some server runtimes). This transport is only
   * for the binary `/adimages` and `/advideos` upload endpoints.
   */
  postForm<T>(
    url: string,
    options: { searchParams?: Record<string, string>; body: FormData },
  ): Promise<T> {
    return this.client
      .post(url, {
        searchParams: options.searchParams,
        body: options.body,
        timeout: false,
      })
      .json<T>()
  }

  delete<T>(url: string, options?: RequestOptions): Promise<T> {
    return this.client.delete(url, options).json<T>()
  }
}

export const facebookAdsGraphClient = new FacebookAdsHttpClient()
