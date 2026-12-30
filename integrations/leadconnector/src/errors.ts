import { SdkException } from "@chatbotx.io/sdk"

/** What went wrong, in fixed words that are safe to log and show. */
export type LeadConnectorFailureKind =
  /** The refresh token or grant is gone: only signing in again helps. */
  | "dead_grant"
  /** The marketplace app's own client id or secret was refused. */
  | "rejected_client"
  | "rate_limited"
  | "unavailable"
  | "unreachable"
  | "unexpected_response"
  | "rejected"

const TRANSIENT_KINDS: ReadonlySet<LeadConnectorFailureKind> = new Set([
  "rate_limited",
  "unavailable",
  "unreachable",
] satisfies LeadConnectorFailureKind[])

/**
 * A failed LeadConnector call. It deliberately carries no response body,
 * request or cause: token responses and errors can repeat tokens and secrets.
 */
export class LeadConnectorApiError extends SdkException {
  readonly statusCode: number
  readonly kind: LeadConnectorFailureKind

  constructor(
    message: string,
    statusCode: number,
    kind: LeadConnectorFailureKind,
  ) {
    super(message, statusCode, statusCode)
    this.statusCode = statusCode
    this.kind = kind
  }

  /** The same call may succeed a moment later. */
  get isTransient(): boolean {
    return TRANSIENT_KINDS.has(this.kind)
  }
}
