import type { MetaBusinessAgentErrorCode } from "@chatbotx.io/integration-meta-business-agent"
import {
  ChatbotXException,
  conflictException,
  notFoundException,
  sanitizePublicText,
} from "../errors"
import { logger } from "../logger"

export const META_BUSINESS_AGENT_ERROR_CODES = {
  termsRequired: "metaBusinessAgentTermsRequired",
  noAccess: "metaBusinessAgentNoAccess",
  notSetUp: "metaBusinessAgentNotSetUp",
  paymentRequired: "metaBusinessAgentPaymentRequired",
  routingSetupRequired: "metaBusinessAgentRoutingSetupRequired",
  reviewRequired: "metaBusinessAgentReviewRequired",
  contentRejected: "metaBusinessAgentContentRejected",
  unavailable: "metaBusinessAgentUnavailable",
  busy: "metaBusinessAgentBusy",
  outcomeUnknown: "metaBusinessAgentOutcomeUnknown",
  businessInfoReset: "metaBusinessAgentBusinessInfoReset",
  storeEmpty: "metaBusinessAgentStoreEmpty",
  rateLimited: "metaBusinessAgentRateLimited",
  conflict: "conflict",
} as const

const CONTENT_REJECTED_DETAIL_MAX_LENGTH = 300
/** Seconds a caller should wait when another request holds the lock. */
const META_BUSINESS_AGENT_BUSY_RETRY_AFTER_SECONDS = 2
const DEFAULT_RATE_LIMIT_RETRY_AFTER_SECONDS = 60

const CONFLICT_STATUS = 409
const UNPROCESSABLE_STATUS = 422
const TOO_MANY_REQUESTS_STATUS = 429
const BAD_GATEWAY_STATUS = 502

export const metaBusinessAgentTermsRequiredException = () =>
  new ChatbotXException(
    "Accept Meta's Terms of Service for the business account first",
    META_BUSINESS_AGENT_ERROR_CODES.termsRequired,
    CONFLICT_STATUS,
  )

export const metaBusinessAgentNoAccessException = () =>
  new ChatbotXException(
    "Meta refused the connection to this number: reconnect the channel",
    META_BUSINESS_AGENT_ERROR_CODES.noAccess,
    CONFLICT_STATUS,
  )

export const metaBusinessAgentNotSetUpException = () =>
  new ChatbotXException(
    "Set up Meta's AI agent for this number first",
    META_BUSINESS_AGENT_ERROR_CODES.notSetUp,
    CONFLICT_STATUS,
  )

export const metaBusinessAgentPaymentRequiredException = () =>
  new ChatbotXException(
    "Meta needs a payment method on the business account to turn the agent on for everyone",
    META_BUSINESS_AGENT_ERROR_CODES.paymentRequired,
    CONFLICT_STATUS,
  )

export const metaBusinessAgentRoutingSetupRequiredException = () =>
  new ChatbotXException(
    "Finish the conversation routing setup for this number in Meta first",
    META_BUSINESS_AGENT_ERROR_CODES.routingSetupRequired,
    CONFLICT_STATUS,
  )

export const metaBusinessAgentReviewRequiredException = () =>
  new ChatbotXException(
    "Meta must review this number's agent before it can be turned on",
    META_BUSINESS_AGENT_ERROR_CODES.reviewRequired,
    CONFLICT_STATUS,
  )

/** `detail` is Meta's text, redacted and capped; it is the only part of Meta's body that leaves the service. */
export const metaBusinessAgentContentRejectedException = (
  detail: string | undefined,
) => {
  const safeDetail = detail
    ? sanitizePublicText(detail, {
        maxLength: CONTENT_REJECTED_DETAIL_MAX_LENGTH,
        redactUrls: true,
      })
    : ""
  return new ChatbotXException(
    safeDetail
      ? `Meta rejected this content: ${safeDetail}`
      : "Meta rejected this content",
    META_BUSINESS_AGENT_ERROR_CODES.contentRejected,
    UNPROCESSABLE_STATUS,
  )
}

export const metaBusinessAgentUnavailableException = () =>
  new ChatbotXException(
    "Meta's AI agent service did not answer. Try again.",
    META_BUSINESS_AGENT_ERROR_CODES.unavailable,
    BAD_GATEWAY_STATUS,
  )

export const metaBusinessAgentBusyException = () => {
  const error = new ChatbotXException(
    "Another change to this number's agent is running. Try again in a moment.",
    META_BUSINESS_AGENT_ERROR_CODES.busy,
    CONFLICT_STATUS,
  )
  error.data = {
    retryAfterSeconds: META_BUSINESS_AGENT_BUSY_RETRY_AFTER_SECONDS,
  }
  return error
}

/** A create/update may or may not have been applied and could not be matched: never sent again. */
export const metaBusinessAgentOutcomeUnknownException = () =>
  new ChatbotXException(
    "Meta may have applied this change but it could not be confirmed. Check the list before trying again.",
    META_BUSINESS_AGENT_ERROR_CODES.outcomeUnknown,
    CONFLICT_STATUS,
  )

/** Emptying a contact field reset the business info and the write-back failed: it must be entered again. */
export const metaBusinessAgentBusinessInfoResetException = () =>
  new ChatbotXException(
    "Meta reset the business info while clearing a field and could not save it back. Enter it again.",
    META_BUSINESS_AGENT_ERROR_CODES.businessInfoReset,
    CONFLICT_STATUS,
  )

export const metaBusinessAgentStoreEmptyException = () =>
  new ChatbotXException(
    "Add at least one product to the store before connecting it to the agent",
    META_BUSINESS_AGENT_ERROR_CODES.storeEmpty,
    CONFLICT_STATUS,
  )

const metaBusinessAgentRateLimitedException = (
  retryAfterSeconds: number | undefined,
) => {
  const error = new ChatbotXException(
    "Meta's AI agent service is rate limiting this number. Try again later.",
    META_BUSINESS_AGENT_ERROR_CODES.rateLimited,
    TOO_MANY_REQUESTS_STATUS,
  )
  error.data = {
    retryAfterSeconds:
      retryAfterSeconds ?? DEFAULT_RATE_LIMIT_RETRY_AFTER_SECONDS,
  }
  return error
}

/**
 * What a failed Meta call is part of. A rollout (enable/disable) reads Meta's
 * answers differently: a settings PUT that conflicts means the number awaits
 * review, and a missing settings record means no agent was onboarded.
 */
export type MetaBusinessAgentOperation = "read" | "write" | "rollout"

/**
 * The shape of the vendor package's `MetaBusinessAgentException`, read
 * structurally: business imports only the package's types, never its runtime.
 */
export type MetaBusinessAgentFailure = Error & {
  code: MetaBusinessAgentErrorCode
  httpStatusCode: number
  detail?: string
  fbTraceId?: string
  retryAfterSeconds?: number
  /** True when the write may or may not have been applied (timeout, 5xx). */
  outcomeUnknown: boolean
}

const FAILURE_NAME = "MetaBusinessAgentException"

export const isMetaBusinessAgentFailure = (
  error: unknown,
): error is MetaBusinessAgentFailure =>
  error instanceof Error &&
  error.name === FAILURE_NAME &&
  "code" in error &&
  "outcomeUnknown" in error

export const isMetaBusinessAgentFailureCode = (
  error: unknown,
  code: MetaBusinessAgentErrorCode,
): error is MetaBusinessAgentFailure =>
  isMetaBusinessAgentFailure(error) && error.code === code

type FailureMapper = (
  failure: MetaBusinessAgentFailure,
  operation: MetaBusinessAgentOperation,
) => ChatbotXException

const mapNotFound: FailureMapper = (_failure, operation) =>
  operation === "rollout"
    ? metaBusinessAgentNotSetUpException()
    : notFoundException("Not found at Meta")

const mapConflict: FailureMapper = (_failure, operation) =>
  operation === "rollout"
    ? metaBusinessAgentReviewRequiredException()
    : conflictException(
        "Meta changed this at the same time. Try again.",
        META_BUSINESS_AGENT_ERROR_CODES.conflict,
      )

const FAILURE_MAPPERS: Record<MetaBusinessAgentErrorCode, FailureMapper> = {
  termsRequired: metaBusinessAgentTermsRequiredException,
  noAccess: metaBusinessAgentNoAccessException,
  notOnboarded: metaBusinessAgentNotSetUpException,
  notFound: mapNotFound,
  alreadyExists: () =>
    conflictException(
      "Meta already has this",
      META_BUSINESS_AGENT_ERROR_CODES.conflict,
    ),
  conflict: mapConflict,
  routingSetupRequired: metaBusinessAgentRoutingSetupRequiredException,
  paymentRequired: metaBusinessAgentPaymentRequiredException,
  contentRejected: (failure) =>
    metaBusinessAgentContentRejectedException(failure.detail),
  invalidRequest: (failure) =>
    metaBusinessAgentContentRejectedException(failure.detail),
  rateLimited: (failure) =>
    metaBusinessAgentRateLimitedException(failure.retryAfterSeconds),
  unavailable: metaBusinessAgentUnavailableException,
  invalidResponse: metaBusinessAgentUnavailableException,
}

/**
 * Turns a Meta failure into the named error callers expose, never Meta's raw
 * body; the original goes to the log with its trace id. Anything that is not a
 * Meta failure is returned unchanged for the caller to rethrow.
 */
export const mapMetaBusinessAgentFailure = (
  error: unknown,
  operation: MetaBusinessAgentOperation,
): unknown => {
  if (!isMetaBusinessAgentFailure(error)) {
    return error
  }
  logger.warn(
    { err: error, fbtraceId: error.fbTraceId, code: error.code, operation },
    "Meta Business Agent call failed",
  )
  return FAILURE_MAPPERS[error.code](error, operation)
}
