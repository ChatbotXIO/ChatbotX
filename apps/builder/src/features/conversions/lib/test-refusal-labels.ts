import type { TestEventRefusalCode } from "@/features/meta-conversions/lib/test-event-refusal"
import { type RATE_LIMITED_REFUSAL, sharedRefusalMessageKey } from "./refusals"

/** What the test dialogs say when Meta itself rejected the test: its own text is never shown. */
export const META_REJECTED_TEST = "testEventFailed"

/** The refusal for a customer whose chat Meta cannot match (e.g. created by an Inbound Webhook); Send stays off for them. */
export const CUSTOMER_UNUSABLE_REFUSAL = "contactNoConversation"

export type BrowserTestRefusalCode =
  | TestEventRefusalCode
  | typeof META_REJECTED_TEST

/** The member-language message of each refusal a test send can come back with. */
export const refusalMessageKey = {
  sampleCustomerRequired:
    "conversions.wizard.test.errors.sampleCustomerRequired",
  contactNotFound: sharedRefusalMessageKey.contactNotFound,
  contactNoConversation: sharedRefusalMessageKey.contactNoConversation,
  testEventCodeInvalid: sharedRefusalMessageKey.testEventCodeInvalid,
  testEventFailed: sharedRefusalMessageKey.testEventFailed,
  rateLimited: sharedRefusalMessageKey.rateLimited,
} as const satisfies Record<
  BrowserTestRefusalCode | typeof RATE_LIMITED_REFUSAL,
  string
>
