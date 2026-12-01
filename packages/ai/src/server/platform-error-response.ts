/**
 * Error responses from a provider called with the platform's key are rewritten
 * before the SDK reads them. Their `message` is the provider talking about the
 * platform's own account (organization id, rate limits, billing state, the
 * masked tail of the key) and it ends up in the workspace-facing Error Log, so
 * a workspace must never see it. The status, the headers (`retry-after`) and
 * the machine-readable identifiers stay, so retry policy and
 * `isInvalidApiKeyError` keep working. Plain web APIs only — no `node:*`
 * (AGENTS.md invariant 25).
 */

// Identifiers the app or the SDK branches on: error type/code/status and
// Gemini's `details[].reason` (`API_KEY_INVALID`). Everything else is dropped.
const SAFE_KEYS = new Set(["type", "code", "status", "reason"])
// Identifier-shaped values only: no spaces, so free text can never ride along.
const SAFE_VALUE = /^[A-Za-z0-9_.:/@-]{1,100}$/
const DROPPED_HEADERS = [
  "content-length",
  "content-encoding",
  "transfer-encoding",
]
const MAX_DEPTH = 4
const MAX_DETAILS = 5

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const sanitizeObject = (
  node: Record<string, unknown>,
  message: string,
  depth: number,
  isErrorObject: boolean,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node)) {
    if (SAFE_KEYS.has(key)) {
      if (
        typeof value === "number" ||
        (typeof value === "string" && SAFE_VALUE.test(value))
      ) {
        out[key] = value
      }
    } else if (key === "error" && isRecord(value) && depth < MAX_DEPTH) {
      out[key] = sanitizeObject(value, message, depth + 1, true)
    } else if (key === "details" && Array.isArray(value) && depth < MAX_DEPTH) {
      out[key] = value
        .slice(0, MAX_DETAILS)
        .filter(isRecord)
        .map((item) => sanitizeObject(item, message, depth + 1, false))
    }
  }
  // Every provider's error schema requires a `message`; give it the generic one.
  if (isErrorObject || "message" in node) {
    out.message = message
  }
  return out
}

/** The generic text a workspace sees instead of the provider's message. */
export const platformErrorMessage = (status: number): string =>
  `Platform AI provider returned an error (HTTP ${status})`

/** Same JSON shape as the provider's error body, minus everything free-form. */
export function sanitizePlatformErrorBody(
  bodyText: string,
  status: number,
): string {
  const message = platformErrorMessage(status)
  let parsed: unknown
  try {
    parsed = JSON.parse(bodyText)
  } catch {
    parsed = undefined
  }
  const out = isRecord(parsed) ? sanitizeObject(parsed, message, 0, false) : {}
  if (!("error" in out || "message" in out)) {
    out.error = { message }
  }
  return JSON.stringify(out)
}

/** A copy of `response` with a sanitized body, same status and headers. */
export function toSanitizedErrorResponse(
  response: Response,
  bodyText: string,
): Response {
  const headers = new Headers(response.headers)
  for (const name of DROPPED_HEADERS) {
    headers.delete(name)
  }
  headers.set("content-type", "application/json")
  return new Response(sanitizePlatformErrorBody(bodyText, response.status), {
    headers,
    status: response.status,
    statusText: response.statusText,
  })
}
