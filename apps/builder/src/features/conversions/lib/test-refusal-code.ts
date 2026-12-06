import { ChatbotXException } from "@chatbotx.io/business/errors"
import { MetaConversionsException } from "@chatbotx.io/integration-meta-conversions"
import { capiTestEventRefusalCodeOf } from "@/features/meta-conversions/lib/capi-operations"
import { CAPI_REQUEST_FAILED_CODE } from "@/features/meta-conversions/lib/surface-capi-error"
import {
  type BrowserTestRefusalCode,
  META_REJECTED_TEST,
} from "./test-refusal-labels"

/**
 * The refusal of a test send a member sees in their own words: a stable code of
 * the service, or `testEventFailed` when Meta rejected the request (a
 * `capiRequestFailed` or a raw Meta exception). Null for anything else, which is
 * rethrown.
 */
export function browserTestRefusalCodeOf(
  error: unknown,
): BrowserTestRefusalCode | null {
  const code = capiTestEventRefusalCodeOf(error)
  if (code) {
    return code
  }
  const isMetaRejection =
    error instanceof MetaConversionsException ||
    (error instanceof ChatbotXException &&
      error.code === CAPI_REQUEST_FAILED_CODE)
  return isMetaRejection ? META_REJECTED_TEST : null
}
