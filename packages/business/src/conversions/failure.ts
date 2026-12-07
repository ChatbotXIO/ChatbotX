import type { ConversionStatus } from "@chatbotx.io/database/partials"
import type { MetaCapiStatus } from "@chatbotx.io/database/schema"
import {
  type MetaCapiFailureReason,
  metaCapiFailureReasons,
  metaCapiSweepErrors,
} from "../meta-conversions/failure-reason"

/** A Meta CAPI event's raw status as the normalized Conversions status. */
export const metaCapiConversionStatus = {
  pending: "queued",
  sending: "queued",
  sent: "sent",
  failed: "failed",
  skipped_no_scope: "skipped",
  skipped_disconnected: "skipped",
  skipped_no_identity: "skipped",
} as const satisfies Record<MetaCapiStatus, ConversionStatus>

/** What an event that did not go out is told as: the Meta reasons plus the two only Auto send and Google Ads have. */
export const conversionFailureCodes = [
  ...metaCapiFailureReasons,
  "regionNotAllowed",
  "noAccount",
] as const
export type ConversionFailureCode = (typeof conversionFailureCodes)[number]

const failureMessages = {
  notConnected:
    "The destination is not connected, so the event was not sent. Reconnect it in Conversions.",
  noClickId:
    "The customer has no ad click or contact detail to match, so the event was not sent.",
  outcomeUnknown:
    "Meta did not answer in time and may already have the event. Check Events Manager before resending.",
  expired: "The event was too old for the platform to accept.",
  deliveryFailed:
    "The platform did not accept the event. Retry it, or check the destination's setup.",
  regionNotAllowed:
    "The customer is in a region where this event cannot be sent.",
  noAccount: "No Google Ads account was set up to receive the event.",
} as const satisfies Record<ConversionFailureCode, string>

/** The stored raw skipped status (`statusReason`) of each store, as a failure code. */
const codeBySkippedStatus: Record<string, ConversionFailureCode> = {
  skipped_disconnected: "notConnected",
  skipped_no_scope: "notConnected",
  skipped_no_identity: "noClickId",
  skipped_region: "regionNotAllowed",
  skipped_no_account: "noAccount",
  skipped_expired: "expired",
}

/**
 * The reserved `capiError` markers (and the Meta CAPI delivery's own codes for the same
 * situations) as a failure code: Auto send and Meta CAPI events end the same way, so
 * the UI says the same thing.
 */
const codeBySweepError: Record<string, ConversionFailureCode> = {
  [metaCapiSweepErrors.expired]: "expired",
  [metaCapiSweepErrors.outcomeUnknown]: "outcomeUnknown",
  [metaCapiSweepErrors.notConnected]: "notConnected",
  [metaCapiSweepErrors.noClickId]: "noClickId",
  integrationNotFound: "notConnected",
  contactInboxNotFound: "noClickId",
  contactInboxWorkspaceMismatch: "noClickId",
}

/**
 * The failure of a finished event, from the raw values every store keeps. The
 * raw provider text (`errorCode`) is never returned: only the fixed sweep
 * markers are recognised and everything else is `deliveryFailed`.
 */
export function toConversionFailure(event: {
  status: ConversionStatus
  statusReason: string | null
  errorCode: string | null
}): { code: ConversionFailureCode; message: string } | null {
  let code: ConversionFailureCode | undefined
  if (event.status === "skipped") {
    code = event.statusReason
      ? codeBySkippedStatus[event.statusReason]
      : undefined
    code ??= "notConnected"
  } else if (event.status === "failed") {
    code =
      (event.errorCode ? codeBySweepError[event.errorCode] : undefined) ??
      "deliveryFailed"
  }
  return code ? { code, message: failureMessages[code] } : null
}

/** The public reason a Meta CAPI event did not reach Meta; null while it is in flight or sent. */
export const deriveMetaCapiFailureReason = (event: {
  capiStatus: MetaCapiStatus
  capiError: string | null
}): MetaCapiFailureReason | null => {
  const failure = toConversionFailure({
    status: metaCapiConversionStatus[event.capiStatus],
    statusReason: event.capiStatus,
    errorCode: event.capiError,
  })
  return (
    metaCapiFailureReasons.find((reason) => reason === failure?.code) ?? null
  )
}
