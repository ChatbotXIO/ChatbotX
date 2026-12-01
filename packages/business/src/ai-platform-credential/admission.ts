import { isPlatformAiProvidersEnabled } from "./gate"
import {
  AiPlatformAdmissionError,
  type PlatformAiGrant,
  type PlatformCallMetadata,
} from "./types"

/**
 * What an admitted request carries until its HTTP outcome is known. The
 * caller MUST end it: `settle("succeeded")` on a 2xx, `settle("unknown")`
 * when the request may have reached the provider without a response,
 * `release()` when the provider certainly did not serve it (≥ 400, a final
 * 3xx, an error before sending — see `isRequestNotSentError`). Both never
 * reject — a write failure is logged and never replaces the caller's error.
 * Idempotent per `requestId`: the charge is held in the handle's memory, so a
 * process that dies before ending it loses the refund (the live counter
 * self-heals on the next quota sync). A no-op handle for calls nobody is
 * charged for.
 */
export type PlatformAdmission = {
  readonly requestId: string
  settle: (outcome: "succeeded" | "unknown") => Promise<void>
  release: () => Promise<void>
}

type PlatformAdmissionHandler = (
  grant: PlatformAiGrant,
  call: PlatformCallMetadata,
) => Promise<PlatformAdmission>

let handler: PlatformAdmissionHandler | undefined

/**
 * The usage service registers the real admission (model gate + quota
 * reserve) when it loads; this module stays free of the DB/workspace graph
 * because `packages/ai`'s fetch wrapper and the builder's schemas import it.
 */
export const registerPlatformAdmissionHandler = (
  next: PlatformAdmissionHandler,
): void => {
  handler = next
}

/**
 * The single hook that runs right before every HTTP request made with a
 * platform key — from `createPlatformAdmissionFetch` (`packages/ai`) and from
 * `decisionConnectionService.postDecision`. Throws `AiPlatformAdmissionError`
 * (never retried) when the kill-switch is off, the credential is gone or off,
 * the (model, capability) has no policy row, or the quota cannot cover the
 * deduction; nothing is sent then. Other errors (a lock timeout, a database
 * error) are transient and retryable. Must be awaited, and the returned
 * handle settled or released (see `PlatformAdmission`).
 *
 * The surcharge mode comes from the grant only (never re-resolved):
 * - `credentialScope === "platform"`: pool + row;
 * - `"owner"` and `ownerId !== credentialOwnerId` (a sub-account on its
 *   reseller's key): the sub-account's row only, never the reseller's pool;
 * - `"owner"` and `ownerId === credentialOwnerId`: no surcharge, like BYOK.
 * The per-message send fee stays in `emitBotMessageSentEvents`, whatever the
 * key.
 */
export const admitPlatformCall = async (
  grant: PlatformAiGrant,
  call: PlatformCallMetadata,
): Promise<PlatformAdmission> => {
  if (!isPlatformAiProvidersEnabled()) {
    throw new AiPlatformAdmissionError("notConfigured")
  }
  // Fail closed: a grant only exists once the credential service (which
  // loads the usage service) ran, so a missing handler is a wiring bug.
  if (!handler) {
    throw new AiPlatformAdmissionError("notConfigured")
  }
  return await handler(grant, call)
}

/**
 * Error codes (Node `cause.code`) that can only happen before a single byte of
 * the request reached the provider: DNS, refused or unreachable connect, a
 * connect timeout, a TLS handshake failure. A request that failed this way was
 * never served, so its charge is released rather than kept as `unknown`.
 */
const NOT_SENT_ERROR_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET_CONNECT_FAILED",
  "ERR_INVALID_URL",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
])

const MAX_CAUSE_DEPTH = 6

/**
 * True when `error` (or a `cause` below it) proves the request never left the
 * process or never got past connecting. A reset or timeout after the request
 * was written is NOT listed: the provider may have served it, so the charge
 * stays (`settle("unknown")`).
 */
export const isRequestNotSentError = (error: unknown): boolean => {
  let current: unknown = error
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth++) {
    if (!current || typeof current !== "object") {
      return false
    }
    const { code, cause } = current as { code?: unknown; cause?: unknown }
    if (typeof code === "string" && NOT_SENT_ERROR_CODES.has(code)) {
      return true
    }
    current = cause
  }
  return false
}
