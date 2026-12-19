import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { APICallError } from "ai"
import { providerErrorFacts } from "../../core/provider-errors"
import { logger } from "../../logger"

/** Who the failed call was made for, for the server log only. */
export type PlatformErrorContext = {
  workspaceId: string
  provider: string
  model: string
}

/** Response headers a retry needs; every other header is dropped. */
const KEPT_HEADERS = new Set(["retry-after", "retry-after-ms"])

/** Body fields a caller may branch on (machine codes, never free text). */
const KEPT_ERROR_FIELDS = ["type", "code", "status"] as const

type MachineReadableError = {
  type?: string | number
  code?: string | number
  status?: string | number
  details?: { reason: string }[]
}

const isCode = (value: unknown): value is string | number =>
  typeof value === "string" || typeof value === "number"

/**
 * The provider error body reduced to machine-readable codes:
 * `{error: {type, code, status, details: [{reason}]}}`. Keeps what
 * `isInvalidApiKeyError` (Gemini `API_KEY_INVALID`) and `isBillingError`
 * (`insufficient_quota`) read; drops messages (they can name the
 * organization, the project or part of the key).
 */
const machineReadableBody = (error: APICallError): string | undefined => {
  let parsed: unknown = error.data
  if (parsed === undefined && typeof error.responseBody === "string") {
    try {
      parsed = JSON.parse(error.responseBody)
    } catch {
      return
    }
  }
  const inner =
    typeof parsed === "object" && parsed !== null && "error" in parsed
      ? parsed.error
      : null
  if (typeof inner !== "object" || inner === null) {
    return
  }
  const kept: MachineReadableError = {}
  for (const field of KEPT_ERROR_FIELDS) {
    const value = Reflect.get(inner, field)
    if (isCode(value)) {
      kept[field] = value
    }
  }
  const details = Reflect.get(inner, "details")
  if (Array.isArray(details)) {
    const reasons = details.flatMap((detail: unknown) => {
      const reason =
        typeof detail === "object" && detail !== null
          ? Reflect.get(detail, "reason")
          : undefined
      return typeof reason === "string" ? [{ reason }] : []
    })
    if (reasons.length > 0) {
      kept.details = reasons
    }
  }
  return Object.keys(kept).length > 0
    ? JSON.stringify({ error: kept })
    : undefined
}

const keptHeaders = (
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined => {
  if (!headers) {
    return
  }
  const kept = Object.fromEntries(
    Object.entries(headers).filter(([name]) =>
      KEPT_HEADERS.has(name.toLowerCase()),
    ),
  )
  return Object.keys(kept).length > 0 ? kept : undefined
}

/** The URL without its query string (a key may ride in `?key=`). */
const withoutQuery = (url: string): string => url.split("?")[0] ?? ""

const isAbortError = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "AbortError" || error.name === "TimeoutError")

/**
 * Hides what a provider error says about the AI Platform's own account (the
 * workspace never sees ChatbotX's or the reseller's organization, project or
 * key) while keeping what callers branch on:
 * - `AiPlatformError` and aborts pass through unchanged;
 * - an `APICallError` becomes a new one with a generic message, the same
 *   `statusCode` and `isRetryable`, only `retry-after` headers, and a body
 *   reduced to machine codes, so `isInvalidApiKeyError` / `isBillingError`
 *   still answer the same;
 * - anything else becomes a generic `Error`.
 *
 * The original error is logged here, server-side only.
 */
export const maskPlatformError = (
  error: unknown,
  context: PlatformErrorContext,
): unknown => {
  if (isAiPlatformError(error) || isAbortError(error)) {
    return error
  }

  logger.warn(
    {
      err: error,
      action: "aiPlatform.providerError",
      ...context,
      ...providerErrorFacts(error),
    },
    "AI Platform provider call failed",
  )

  if (APICallError.isInstance(error)) {
    const status = error.statusCode
    return new APICallError({
      message:
        status === undefined
          ? "AI Platform provider request failed."
          : `AI Platform provider request failed (HTTP ${status}).`,
      url: withoutQuery(error.url),
      requestBodyValues: {},
      statusCode: status,
      responseHeaders: keptHeaders(error.responseHeaders),
      responseBody: machineReadableBody(error),
      isRetryable: error.isRetryable,
    })
  }

  return new Error("AI Platform provider request failed.")
}
