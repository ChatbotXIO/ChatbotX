import type { MetaCapiStatus } from "@chatbotx.io/database/schema"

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
 * What the sweeper stores in `capiError` when it ends an event itself. A fixed,
 * reserved string (`capi:` never starts a Graph or worker message) so the
 * public reason is derived exactly, not guessed from free text.
 */
export const metaCapiSweepErrors = {
  expired: "capi:expired",
  outcomeUnknown: "capi:outcomeUnknown",
} as const satisfies Record<
  Extract<MetaCapiFailureReason, "expired" | "outcomeUnknown">,
  string
>

const reasonBySkippedStatus: Partial<
  Record<MetaCapiStatus, MetaCapiFailureReason>
> = {
  skipped_disconnected: "notConnected",
  skipped_no_scope: "notConnected",
  skipped_no_identity: "noClickId",
}

const reasonBySweepError: Record<string, MetaCapiFailureReason> = {
  [metaCapiSweepErrors.expired]: "expired",
  [metaCapiSweepErrors.outcomeUnknown]: "outcomeUnknown",
}

/** The public reason an event did not reach Meta; null while it is in flight or sent. */
export const deriveMetaCapiFailureReason = (event: {
  capiStatus: MetaCapiStatus
  capiError: string | null
}): MetaCapiFailureReason | null => {
  const skipped = reasonBySkippedStatus[event.capiStatus]
  if (skipped) {
    return skipped
  }
  if (event.capiStatus !== "failed") {
    return null
  }
  return (
    (event.capiError ? reasonBySweepError[event.capiError] : undefined) ??
    "deliveryFailed"
  )
}
