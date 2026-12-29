import type { ConnectSessionStatus } from "@chatbotx.io/database/partials"
import { BROWSER_MISMATCH_CONNECT_ERROR } from "@chatbotx.io/utils/connection"

/**
 * Which message block `/connect/{sessionId}` shows for a given
 * `ConnectSession.status` (or `null` when the session id resolved to
 * nothing at all). `"pending"`/`"awaiting_selection"` are still-in-flight
 * states, mapped to `"processing"` (auto-refreshing), never `"failed"`.
 * `"authorized"` is a transient active status `claimAuthorization`
 * (`packages/business/src/connect-session/service.ts`) writes to atomically
 * claim an OAuth callback before exchanging its code — `attachAuthorization`
 * moves it on to `awaiting_selection` moments later — kept here (mapped the
 * same as the other in-flight states) so a page load that lands mid-claim
 * doesn't fall through to `"failed"`.
 * Every other value (including a genuinely unknown future
 * status) falls back to `"failed"` rather than silently misreporting
 * progress as success. A `browser_mismatch` callback error (a bound
 * session finished from another browser) wins over any status: the page is
 * neutral and changes nothing about the session.
 *
 * Extracted as a pure function so this mapping — the one behavior in this
 * page with real branching to get wrong — is unit-testable without
 * `@testing-library/react` (not a dependency of this app) or a React
 * render harness.
 */
type ConnectSessionMessageKind =
  | "invalid"
  | "processing"
  | "completed"
  | "cancelled"
  | "expired"
  | "failed"
  | "browserMismatch"

export function resolveConnectSessionMessageKind(
  status: ConnectSessionStatus | null,
  connectError?: string | null,
): ConnectSessionMessageKind {
  if (connectError === BROWSER_MISMATCH_CONNECT_ERROR) {
    return "browserMismatch"
  }
  if (!status) {
    return "invalid"
  }
  switch (status) {
    case "pending":
    case "authorized":
    case "awaiting_selection":
      return "processing"
    case "completed":
      return "completed"
    case "cancelled":
      return "cancelled"
    case "expired":
      return "expired"
    default:
      return "failed"
  }
}
