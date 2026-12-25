import { isAiPlatformError } from "@chatbotx.io/business/ai-platform/client"
import { APICallError } from "ai"
import {
  BILLING_CODES,
  findApiCallError,
  isBillingError,
  isInvalidApiKeyError,
} from "../../core/provider-errors"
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
  type?: string
  code?: string
  status?: string
  details?: { reason: string }[]
}

const safeCodes = new Set([
  ...BILLING_CODES,
  "context_length_exceeded",
  "input_too_long",
  "invalid_api_key",
  "invalid_request_error",
  "API_KEY_INVALID",
  "INVALID_ARGUMENT",
  "rate_limit_error",
  "rate_limit_exceeded",
  "slow_down",
  "content_policy_violation",
  "moderation_blocked",
  "RESOURCE_EXHAUSTED",
  "UNAUTHENTICATED",
])
const isCode = (value: unknown): value is string =>
  typeof value === "string" && safeCodes.has(value)

/**
 * The provider error body reduced to machine-readable codes:
 * `{error: {type, code, status, details: [{reason}]}}`. Keeps what
 * `isInvalidApiKeyError` (Gemini `API_KEY_INVALID`) and `isBillingError`
 * (`insufficient_quota`) read; drops messages (they can name the
 * organization, the project or part of the key).
 */
const machineReadableBody = (
  error: APICallError,
): MachineReadableError | undefined => {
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
      return reason === "API_KEY_INVALID" ? [{ reason }] : []
    })
    if (reasons.length > 0) {
      kept.details = reasons
    }
  }
  return Object.keys(kept).length > 0 ? kept : undefined
}

const retryDelay = /^\d{1,12}(\.\d{1,3})?$/
const keptHeaders = (
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined => {
  if (!headers) {
    return
  }
  const kept = Object.fromEntries(
    Object.entries(headers).filter(([name, value]) => {
      if (!KEPT_HEADERS.has(name.toLowerCase()) || typeof value !== "string") {
        return false
      }
      if (retryDelay.test(value)) {
        return true
      }
      return (
        name.toLowerCase() === "retry-after" &&
        new Date(value).toUTCString() === value &&
        value !== "Invalid Date"
      )
    }),
  )
  return Object.keys(kept).length > 0 ? kept : undefined
}

const requestIdPattern =
  /^(?:req_[a-zA-Z0-9]{8,64}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/

// Rebuild the error at the provider boundary. Neither consumers nor log
// transports should ever receive an SDK request, URL, stack or cause.
export const maskPlatformError = (
  error: unknown,
  context: PlatformErrorContext,
): unknown => {
  if (isAiPlatformError(error)) {
    return error
  }
  if (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  ) {
    return new DOMException("AI Platform request interrupted.", error.name)
  }
  const api = findApiCallError(error)
  const status =
    api && Number.isInteger(api.statusCode) ? api.statusCode : undefined
  const rawId =
    api?.responseHeaders?.["x-request-id"] ??
    api?.responseHeaders?.["request-id"]
  const body = api ? machineReadableBody(api) : undefined
  const isRetryable =
    api?.isRetryable === true &&
    !isBillingError(api) &&
    !isInvalidApiKeyError(api)
  logger.warn(
    {
      action: "aiPlatform.providerError",
      workspaceId: context.workspaceId,
      provider: context.provider,
      model: context.model,
      statusCode: status,
      providerCode: body?.code,
      isRetryable,
      requestId:
        typeof rawId === "string" && requestIdPattern.test(rawId)
          ? rawId
          : undefined,
    },
    "AI Platform provider call failed",
  )
  if (api) {
    return new APICallError({
      message:
        status === undefined
          ? "AI Platform provider request failed."
          : `AI Platform provider request failed (HTTP ${status}).`,
      url: "",
      requestBodyValues: {},
      statusCode: status,
      responseHeaders: keptHeaders(api.responseHeaders),
      responseBody: body ? JSON.stringify({ error: body }) : undefined,
      isRetryable,
    })
  }

  return new Error("AI Platform provider request failed.")
}
