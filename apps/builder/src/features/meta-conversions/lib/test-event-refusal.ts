import type { MetaConversionsErrorKey } from "@chatbotx.io/business/meta-conversions/error-table"

/**
 * The refusals of a test event that carry a stable code of their own, so a
 * browser caller can show its own translation instead of the English message.
 */
const TEST_EVENT_REFUSAL_CODES = [
  "sampleCustomerRequired",
  "contactNotFound",
  "contactNoConversation",
  "testEventCodeInvalid",
] as const satisfies readonly MetaConversionsErrorKey[]

export type TestEventRefusalCode = (typeof TEST_EVENT_REFUSAL_CODES)[number]

export const isTestEventRefusalCode = (
  reason: string,
): reason is TestEventRefusalCode =>
  TEST_EVENT_REFUSAL_CODES.some((code) => code === reason)
