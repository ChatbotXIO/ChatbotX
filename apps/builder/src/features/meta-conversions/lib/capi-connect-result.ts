import { appendRedirectSearchParams } from "@/lib/channel-reconnect"

/** Channels whose Conversions API connect is a Facebook OAuth action round trip (WhatsApp has its own start route). */
export const CAPI_OAUTH_CHANNELS = ["messenger", "instagram"] as const

export type CapiOAuthChannel = (typeof CAPI_OAUTH_CHANNELS)[number]

/** Most integrations one Facebook confirmation may connect. Meta's safe batch size is unverified: this and the concurrency are conservative defaults. */
export const BULK_CONNECT_MAX_INTEGRATIONS = 50
/** Integrations connected at the same time after the one confirmation, to stay under Meta's rate limits. */
export const BULK_CONNECT_CONCURRENCY = 3

const CAPI_CONNECT_ERROR_REASONS = [
  "cancelled",
  "notFound",
  "pageNotFound",
  "accountNotFound",
  "datasetFailed",
  "sessionExpired",
  "failed",
] as const

export type CapiConnectErrorReason = (typeof CAPI_CONNECT_ERROR_REASONS)[number]

/**
 * Outcome of the dedicated Conversions API connect. Handlers return it instead
 * of redirecting so a try/catch around Graph calls can never swallow the
 * NEXT_REDIRECT control-flow error — the OAuth callback owns every redirect.
 */
export type CapiConnectResult =
  | { status: "success" }
  | { status: "error"; reason: CapiConnectErrorReason }

const CAPI_CONNECT_RESULT_PARAM = "capiConnect"
const CAPI_CONNECT_REASON_PARAM = "capiReason"

/** Where the OAuth callback sends the admin back to: the Conversions page the connect started from, carrying the outcome. */
export function buildCapiConnectRedirectUrl(
  safeReferer: string,
  result: CapiConnectResult,
): string {
  return appendRedirectSearchParams(
    safeReferer,
    result.status === "success"
      ? { [CAPI_CONNECT_RESULT_PARAM]: "success" }
      : {
          [CAPI_CONNECT_RESULT_PARAM]: "error",
          [CAPI_CONNECT_REASON_PARAM]: result.reason,
        },
  )
}

/** Reads the outcome back off the Conversions page URL; `null` when the page was not reached from a connect. */
export function readCapiConnectResult(
  searchParams: Pick<URLSearchParams, "get">,
): CapiConnectResult | null {
  const result = searchParams.get(CAPI_CONNECT_RESULT_PARAM)
  if (result === "success") {
    return { status: "success" }
  }
  if (result !== "error") {
    return null
  }
  const reason = searchParams.get(CAPI_CONNECT_REASON_PARAM)
  return {
    status: "error",
    reason:
      CAPI_CONNECT_ERROR_REASONS.find((candidate) => candidate === reason) ??
      "failed",
  }
}

const CAPI_BATCH_RESULT_VALUE = "batch"
const CAPI_BATCH_CONNECTED_PARAM = "connected"
const CAPI_BATCH_FAILED_PARAM = "failed"

/** What the bulk connect redirect carries: counts only, never ids (per-destination results live in the setup state). */
export type CapiBatchResult = { connected: number; failed: number }

/** What the callback hands back for a bulk connect, next to a single connect's `CapiConnectResult`. */
export type CapiBatchOutcome = CapiBatchResult & { status: "batch" }

/** Where the bulk OAuth callback sends the admin back to: the Destinations list, carrying the counts. */
export function buildCapiBatchRedirectUrl(
  safeReferer: string,
  result: CapiBatchResult,
): string {
  return appendRedirectSearchParams(safeReferer, {
    [CAPI_CONNECT_RESULT_PARAM]: CAPI_BATCH_RESULT_VALUE,
    [CAPI_BATCH_CONNECTED_PARAM]: String(result.connected),
    [CAPI_BATCH_FAILED_PARAM]: String(result.failed),
  })
}

const readCount = (value: string | null): number | null => {
  const count = Number(value)
  return value !== null &&
    Number.isInteger(count) &&
    count >= 0 &&
    count <= BULK_CONNECT_MAX_INTEGRATIONS
    ? count
    : null
}

/** Reads the counts back off the Destinations URL; `null` when the page was not reached from a bulk connect. */
export function readCapiBatchResult(
  searchParams: Pick<URLSearchParams, "get">,
): CapiBatchResult | null {
  if (searchParams.get(CAPI_CONNECT_RESULT_PARAM) !== CAPI_BATCH_RESULT_VALUE) {
    return null
  }
  const connected = readCount(searchParams.get(CAPI_BATCH_CONNECTED_PARAM))
  const failed = readCount(searchParams.get(CAPI_BATCH_FAILED_PARAM))
  return connected === null || failed === null ? null : { connected, failed }
}
