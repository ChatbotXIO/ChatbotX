import type {
  ConversionEventActionRefusal,
  ConversionEventDetail,
} from "@chatbotx.io/business"
import { type RATE_LIMITED_REFUSAL, sharedRefusalMessageKey } from "./refusals"

/**
 * What a refused retry or resend (or an action that is closed) reads as. Several
 * reasons share one message: the member needs the fix, not the internal reason.
 */
export const eventActionRefusalMessageKey = {
  notMetaEvent: "conversions.events.actions.refusals.notRetryable",
  notFailed: "conversions.events.actions.refusals.notRetryable",
  alreadyRetrying: "conversions.events.actions.refusals.notRetryable",
  resendRaced: "conversions.events.actions.refusals.notRetryable",
  copyGone: "conversions.events.actions.refusals.notRetryable",
  outcomeUnknown: "conversions.events.failure.outcomeUnknown",
  tooOld: "conversions.events.actions.refusals.tooOld",
  pastRetryWindow: "conversions.events.actions.refusals.tooOld",
  stillSending: "conversions.events.actions.refusals.stillSending",
  testEvent: "conversions.events.actions.refusals.testEvent",
  destinationNotConnected: sharedRefusalMessageKey.destinationNotConnected,
  orderEventSentAgain:
    "conversions.events.actions.refusals.orderEventSentAgain",
  resentAsCopy: "conversions.events.actions.refusals.resentAsCopy",
  contactNotAccessible:
    "conversions.events.actions.refusals.contactNotAccessible",
  assignedContactsOnly:
    "conversions.events.actions.refusals.assignedContactsOnly",
  superAdminOnly: "conversions.events.actions.refusals.superAdminOnly",
  notFound: "conversions.events.actions.refusals.notFound",
  rateLimited: sharedRefusalMessageKey.rateLimited,
} as const satisfies Record<
  ConversionEventActionRefusal | typeof RATE_LIMITED_REFUSAL,
  string
>

/**
 * The closed actions of an event the member should be told about. The others
 * (a sent event cannot be retried, a test cannot be resent) simply do not
 * apply, so their button is not shown and nothing is said.
 */
const EXPLAINED_REFUSALS: readonly ConversionEventActionRefusal[] = [
  "outcomeUnknown",
  "tooOld",
  "pastRetryWindow",
  "destinationNotConnected",
  "orderEventSentAgain",
  "resentAsCopy",
  "contactNotAccessible",
  "assignedContactsOnly",
  "superAdminOnly",
]

/** The message keys that explain why an action is closed, each once. */
export function explainedRefusalKeys(
  actions: ConversionEventDetail["actions"],
): string[] {
  const keys = [actions.retry, actions.resend].flatMap((action) =>
    !action.allowed &&
    action.reason &&
    EXPLAINED_REFUSALS.includes(action.reason)
      ? [eventActionRefusalMessageKey[action.reason]]
      : [],
  )
  return [...new Set(keys)]
}
