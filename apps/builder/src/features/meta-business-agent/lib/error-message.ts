import { ORPCError } from "@orpc/client"
import { useTranslations } from "next-intl"

/**
 * The oRPC error codes of the agent procedures, mapped to their copy. A code
 * not listed here (or a non-oRPC failure) reads as the generic unknown error.
 */
const ERROR_MESSAGE_KEYS = {
  conflict: "metaBusinessAgent.errors.conflict",
  metaBusinessAgentBudgetChanged: "metaBusinessAgent.errors.budgetChanged",
  metaBusinessAgentBudgetInvalid: "metaBusinessAgent.errors.budgetInvalid",
  metaBusinessAgentBusy: "metaBusinessAgent.errors.busy",
  metaBusinessAgentBusinessInfoReset:
    "metaBusinessAgent.errors.businessInfoReset",
  metaBusinessAgentConnectorManaged:
    "metaBusinessAgent.errors.connectorManaged",
  metaBusinessAgentContentRejected: "metaBusinessAgent.errors.contentRejected",
  metaBusinessAgentFileChanged: "metaBusinessAgent.errors.fileChanged",
  metaBusinessAgentFileTooLarge: "metaBusinessAgent.errors.fileTooLarge",
  metaBusinessAgentFileTypeUnsupported:
    "metaBusinessAgent.errors.fileTypeUnsupported",
  metaBusinessAgentNameTaken: "metaBusinessAgent.errors.nameTaken",
  metaBusinessAgentNoAccess: "metaBusinessAgent.errors.noAccess",
  metaBusinessAgentNotSetUp: "metaBusinessAgent.errors.notSetUp",
  metaBusinessAgentOutcomeUnknown: "metaBusinessAgent.errors.outcomeUnknown",
  metaBusinessAgentPaymentRequired: "metaBusinessAgent.errors.paymentRequired",
  metaBusinessAgentRateLimited: "metaBusinessAgent.errors.rateLimited",
  metaBusinessAgentReviewRequired: "metaBusinessAgent.errors.reviewRequired",
  metaBusinessAgentRoutingSetupRequired:
    "metaBusinessAgent.errors.routingSetupRequired",
  metaBusinessAgentStoreEmpty: "metaBusinessAgent.errors.storeEmpty",
  metaBusinessAgentTermsRequired: "metaBusinessAgent.errors.termsRequired",
  metaBusinessAgentTestNumbersFull: "metaBusinessAgent.errors.testNumbersFull",
  metaBusinessAgentTooManyUploads: "metaBusinessAgent.errors.tooManyUploads",
  metaBusinessAgentUnavailable: "metaBusinessAgent.errors.unavailable",
  metaBusinessAgentUnexpectedResponse:
    "metaBusinessAgent.errors.unexpectedResponse",
  metaBusinessAgentUploadNotFound: "metaBusinessAgent.errors.uploadNotFound",
  workspaceDeletionStarted: "metaBusinessAgent.errors.workspaceDeletionStarted",
  tooManyRequests: "metaBusinessAgent.errors.rateLimited",
} as const

export type KnownErrorCode = keyof typeof ERROR_MESSAGE_KEYS

const isKnownErrorCode = (code: string): code is KnownErrorCode =>
  Object.hasOwn(ERROR_MESSAGE_KEYS, code)

export const getErrorCode = (error: unknown): string | null =>
  error instanceof ORPCError ? error.code : null

/** Returns the translated message for a failed agent call. */
export const useMetaBusinessAgentErrorMessage = () => {
  const t = useTranslations()
  return (error: unknown): string => {
    const code = getErrorCode(error)
    return code !== null && isKnownErrorCode(code)
      ? t(ERROR_MESSAGE_KEYS[code])
      : t("messages.unknownError")
  }
}
