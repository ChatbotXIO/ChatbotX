import { META_CAPI_OUTCOME_UNKNOWN_ERROR } from "@chatbotx.io/database/partials"

/**
 * The only failure causes that leave the server. The raw `capiError` (a Graph
 * message that can echo identifiers) is never exposed; clients get one of these.
 */
export const metaCapiFailureReasons = [
  "notConnected",
  "noClickId",
  "outcomeUnknown",
  "expired",
  "deliveryFailed",
] as const

export type MetaCapiFailureReason = (typeof metaCapiFailureReasons)[number]

/**
 * What the sweeper or a send stores in `capiError` when it ends an event itself, with
 * no answer from Meta to quote. A fixed, reserved string (`capi:` never starts a Graph
 * or worker message) so the public reason is derived exactly, not guessed from free
 * text.
 */
export const metaCapiSweepErrors = {
  expired: "capi:expired",
  outcomeUnknown: META_CAPI_OUTCOME_UNKNOWN_ERROR,
  /** The destination is gone or disconnected: nothing can send the event. */
  notConnected: "capi:notConnected",
  /** The contact's identity for the send is missing or does not belong to the destination. */
  noClickId: "capi:noClickId",
} as const satisfies Record<
  Extract<
    MetaCapiFailureReason,
    "expired" | "outcomeUnknown" | "notConnected" | "noClickId"
  >,
  string
>
