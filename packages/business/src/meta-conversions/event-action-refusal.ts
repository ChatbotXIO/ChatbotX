import {
  type ConversionEventActionRefusal,
  conversionEventActionRefusalSchema,
} from "../conversions/schema"
import {
  type MetaConversionsErrorKey,
  MetaConversionsRequestError,
  metaConversionsErrors,
} from "./errors"

/**
 * What a refused retry or resend says, in the words an API caller reads. The
 * browser never shows these: it gets the stable `reason` and words it itself.
 */
export const eventActionRefusalMessages = {
  notMetaEvent:
    "Only Meta Conversions API events can be resent, and only Meta and Google Ads events retried.",
  notFailed: "Only a failed event can be retried.",
  outcomeUnknown:
    "Meta may already have this event. Check Events Manager; if it is missing, send it again with resend.",
  tooOld: metaConversionsErrors.eventTooOld.message,
  pastRetryWindow:
    "This event is past its retry window and is kept for history only.",
  stillSending: "This event is still being sent.",
  testEvent: "A test event cannot be resent.",
  destinationNotConnected:
    metaConversionsErrors.destinationNotConnected.message,
  orderEventSentAgain: metaConversionsErrors.orderEventSentAgain.message,
  resentAsCopy:
    "This event was already resent as a new event, so it can no longer be retried.",
  alreadyRetrying: "This event is already being retried.",
  resendRaced: "Several resends of this event ran at once. Try again.",
  copyGone:
    "The copy this resend key made no longer exists. Resend again with a new idempotency key.",
  contactNotAccessible:
    "The customer of this event is outside the contacts this member may access.",
  assignedContactsOnly:
    "This member is limited to assigned contacts, so cannot resend events that have no contact.",
  superAdminOnly:
    "Only a workspace super admin can retry a Google Ads conversion.",
  notFound: metaConversionsErrors.notFound.message,
} as const satisfies Record<ConversionEventActionRefusal, string>

/** The error key each refusal is thrown under; every other one is `notRetryable`. */
const errorKeyOf: Partial<
  Record<ConversionEventActionRefusal, MetaConversionsErrorKey>
> = {
  destinationNotConnected: "destinationNotConnected",
  orderEventSentAgain: "orderEventSentAgain",
  notFound: "notFound",
}

/**
 * The refusal of a retry or resend as the error API callers get: the same code and
 * message as ever, plus the stable `reason` in `data`. `message` overrides the
 * text of a refusal that names something (the newer event of `orderEventSentAgain`).
 */
export function eventActionRefusedError(
  reason: ConversionEventActionRefusal,
  message?: string,
): MetaConversionsRequestError {
  const error = new MetaConversionsRequestError(
    errorKeyOf[reason] ?? "notRetryable",
    message ?? eventActionRefusalMessages[reason],
  )
  error.data = { reason }
  return error
}

/**
 * The reason a retry or resend was refused, from the error it threw; null for any
 * other failure (which the caller must rethrow).
 */
export function eventActionRefusalOf(
  error: unknown,
): ConversionEventActionRefusal | null {
  const parsed = conversionEventActionRefusalSchema.safeParse(
    error instanceof MetaConversionsRequestError ? error.data?.reason : null,
  )
  return parsed.success ? parsed.data : null
}
