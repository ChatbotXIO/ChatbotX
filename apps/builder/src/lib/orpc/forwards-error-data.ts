import type { ChatbotXException } from "@chatbotx.io/business/errors"
import type { metaConversionsErrors } from "@chatbotx.io/business/meta-conversions/error-table"
import { MetaConversionsRequestError } from "@chatbotx.io/business/meta-conversions/errors"
import { STRUCTURED_ERROR_CODES } from "./orpc-error-helper"

/**
 * The refusals of a retry or resend that reuse a generic code (`notFound`,
 * `destinationNotConnected`). Their `data.reason` is forwarded only from the
 * Conversions error class, so the same code thrown anywhere else never exposes its
 * `data`.
 */
const META_CONVERSIONS_STRUCTURED_CODES: ReadonlySet<string> = new Set([
  "destinationNotConnected" satisfies typeof metaConversionsErrors.destinationNotConnected.code,
  "notFound" satisfies typeof metaConversionsErrors.notFound.code,
])

/** Whether the `data` of a declared failure reaches the API caller. */
export const forwardsErrorData = (error: ChatbotXException): boolean =>
  STRUCTURED_ERROR_CODES.has(error.code) ||
  (error instanceof MetaConversionsRequestError &&
    META_CONVERSIONS_STRUCTURED_CODES.has(error.code))
