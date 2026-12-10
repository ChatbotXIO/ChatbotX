import { z } from "zod"
import type { VideoProviderErrorCode } from "./provider"

/** The documented error body: `{ "error": { "code", "message" } }` (error-codes page of the ModelArk docs). */
const errorBody = z.object({
  error: z
    .object({ code: z.string().nullish(), message: z.string().nullish() })
    .nullish(),
})

export type ProviderError = { code: string | null; message: string | null }

/** `error.code` and `error.message` of an error answer; both `null` when the body is not the documented shape. */
export const readError = async (response: Response): Promise<ProviderError> => {
  const parsed = errorBody.safeParse(await response.json().catch(() => null))
  return {
    code: parsed.success ? (parsed.data.error?.code ?? null) : null,
    message: parsed.success ? (parsed.data.error?.message ?? null) : null,
  }
}

const DETAIL_MAX_CHARS = 300
const REDACTED = "[removed]"
/** Anything that looks like a credential: `Bearer x`, `sk-...`, `key=...`, `token: ...`, a long unbroken run of letters and digits. */
const SECRET_PATTERNS = [
  /\bBearer\s+\S+/gi,
  /\b(?:api[_-]?key|token|secret|authorization|password)\s*[:=]\s*\S+/gi,
  /\bsk-[\w-]{8,}/gi,
  /[\w-]{32,}/g,
]

/**
 * The provider's own `code: message` for an error our codes do not name, shown
 * to the seller under our generic message. Stripped of anything key-like
 * (including the account's own key) and cut to 300 characters; `null` when the
 * provider said nothing.
 */
export const providerErrorDetail = (
  error: ProviderError,
  apiKey?: string,
): string | undefined => {
  const text = [error.code, error.message].filter(Boolean).join(": ")
  if (!text) {
    return
  }
  let clean = apiKey ? text.split(apiKey).join(REDACTED) : text
  for (const pattern of SECRET_PATTERNS) {
    clean = clean.replace(pattern, REDACTED)
  }
  return clean.slice(0, DETAIL_MAX_CHARS)
}

/** Codes of a wrong or missing key (401 `AuthenticationError`, `MissingHeader`): the only ones that mean "the key is bad". */
const AUTH_CODES = new Set(["AuthenticationError", "MissingHeader"])

/** Whether an answer with this code (or none) is the provider rejecting the key itself. */
export const isAuthRejection = (code: string | null): boolean =>
  code === null || AUTH_CODES.has(code)

const REAL_PERSON_CODES = new Set([
  "InputImageSensitiveContentDetected.PrivacyInformation",
  "InputVideoSensitiveContentDetected.PrivacyInformation",
])

/**
 * What a documented provider error code means for a job, or `null` for a code
 * this table does not know (the caller then decides by the HTTP status).
 * `QuotaExceeded` appears in the docs for an exhausted free-trial quota, for
 * too many queued tasks and for a usage quota; they share one code and none is
 * fixed by retrying at once, so all end the job as `videoQuotaExceeded`.
 */
export const providerErrorCodeOf = (
  code: string | null,
): VideoProviderErrorCode | null => {
  if (!code) {
    return null
  }
  switch (code) {
    case "AccountOverdueError":
    case "InvalidAccountStatus":
    // 403 "your account balance is overdue" (error-codes page): not a bad key.
    case "OperationDenied.ServiceOverdue":
      return "videoAccountOverdue"
    case "OperationDenied.ServiceNotOpen":
    case "ModelNotOpen":
      return "videoModelNotOpen"
    case "SetLimitExceeded":
    case "QuotaExceeded":
      return "videoQuotaExceeded"
    default:
      break
  }
  if (REAL_PERSON_CODES.has(code)) {
    return "videoRealFaceRejected"
  }
  return code.includes("SensitiveContentDetected")
    ? "videoContentRejected"
    : null
}
