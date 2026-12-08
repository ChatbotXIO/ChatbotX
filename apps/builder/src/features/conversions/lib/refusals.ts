import { metaConversionsErrors } from "@chatbotx.io/business/meta-conversions/error-table"

/** What a browser action answers (as data) when the send limit is hit, so the member reads a translated message. */
export const RATE_LIMITED_REFUSAL = "rateLimited" as const
/** The code the shared API rate limiter throws with. */
export const TOO_MANY_REQUESTS_CODE = "tooManyRequests"

/**
 * The refusals that several surfaces (send, import, test dialogs, event
 * actions) word the same way: declared once here, picked by each surface's own
 * table. The server answers with a stable error `code`; the browser words it
 * itself (invariant 7).
 */
export const sharedRefusalMessageKey = {
  rateLimited: "conversions.send.refusals.rateLimited",
  testEventFailed: "conversions.send.refusals.testEventFailed",
  testEventCodeInvalid: "conversions.wizard.test.errors.testEventCodeInvalid",
  destinationNotConnected: "conversions.send.customer.notConnected",
  contactNotFound: "conversions.wizard.test.errors.contactNotFound",
  contactNoConversation: "conversions.wizard.test.errors.contactNoConversation",
} as const

/** The shared refusals that come from an error code (the other shared messages are only worded here). */
type SharedCodeRefusal =
  | "testEventCodeInvalid"
  | "testEventFailed"
  | "destinationNotConnected"
  | "rateLimited"

/** The error codes of the shared refusals, to spread into a surface's table. */
export const sharedRefusalRows: readonly (readonly [
  string,
  SharedCodeRefusal,
])[] = [
  [metaConversionsErrors.testEventCodeInvalid.code, "testEventCodeInvalid"],
  [metaConversionsErrors.testEventFailed.code, "testEventFailed"],
  [
    metaConversionsErrors.destinationNotConnected.code,
    "destinationNotConnected",
  ],
  [metaConversionsErrors.rateLimited.code, "rateLimited"],
  [TOO_MANY_REQUESTS_CODE, "rateLimited"],
]

/** Looks an error `code` up in a surface's rows. */
export function refusalLookup<Refusal extends string>(
  rows: readonly (readonly [string, Refusal])[],
) {
  const byCode = new Map<string, Refusal>(rows)
  return {
    /** The refusal a code stands for, or null for an unexpected failure that must be thrown. */
    of: (code: string): Refusal | null => byCode.get(code) ?? null,
    has: (code: string): boolean => byCode.has(code),
  }
}
