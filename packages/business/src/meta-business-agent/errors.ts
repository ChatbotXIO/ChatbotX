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
  testNumbersFull: "metaBusinessAgentTestNumbersFull",
  connectorManaged: "metaBusinessAgentConnectorManaged",
  nameTaken: "metaBusinessAgentNameTaken",
  fileTooLarge: "metaBusinessAgentFileTooLarge",
  fileTypeUnsupported: "metaBusinessAgentFileTypeUnsupported",
  uploadNotFound: "metaBusinessAgentUploadNotFound",
  tooManyUploads: "metaBusinessAgentTooManyUploads",
  fileChanged: "metaBusinessAgentFileChanged",
  budgetChanged: "metaBusinessAgentBudgetChanged",
  budgetInvalid: "metaBusinessAgentBudgetInvalid",
  unexpectedResponse: "metaBusinessAgentUnexpectedResponse",
  conflict: "conflict",
} as const

const CONTENT_REJECTED_DETAIL_MAX_LENGTH = 300
/** Seconds a caller should wait when another request holds the lock. */
const META_BUSINESS_AGENT_BUSY_RETRY_AFTER_SECONDS = 2
const DEFAULT_RATE_LIMIT_RETRY_AFTER_SECONDS = 60

const CONFLICT_STATUS = 409
const NOT_FOUND_STATUS = 404
const PAYLOAD_TOO_LARGE_STATUS = 413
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

const sanitizeMetaDetail = (detail: string | undefined): string =>
  detail
    ? sanitizePublicText(detail, {
        maxLength: CONTENT_REJECTED_DETAIL_MAX_LENGTH,
        redactUrls: true,
      })
    : ""

/** `detail` is Meta's text, redacted and capped, kept so technical details still show it. */
export const metaBusinessAgentPaymentRequiredException = (detail?: string) => {
  const safeDetail = sanitizeMetaDetail(detail)
  const message =
    "Meta refused to turn the agent on for everyone; this usually means the business account has no payment method"
  return new ChatbotXException(
    safeDetail ? `${message}: ${safeDetail}` : message,
    META_BUSINESS_AGENT_ERROR_CODES.paymentRequired,
    CONFLICT_STATUS,
  )
}

/** What Meta answered, kept on the exception a mapper returns (`cause`). */
type MetaFailureCause = {
  metaStatus: number
  metaCode: string
  detail?: string
}

const withMetaCause = (
  exception: ChatbotXException,
  failure: MetaBusinessAgentFailure,
): ChatbotXException =>
  Object.assign(exception, {
    cause: {
      metaStatus: failure.httpStatusCode,
      metaCode: failure.code,
      detail: failure.detail,
    } satisfies MetaFailureCause,
  })

const readMetaCause = (error: unknown): MetaFailureCause | null => {
  const cause = error instanceof Error ? error.cause : null
  return typeof cause === "object" &&
    cause !== null &&
    "metaStatus" in cause &&
    typeof cause.metaStatus === "number" &&
    "metaCode" in cause &&
    typeof cause.metaCode === "string"
    ? (cause as MetaFailureCause)
    : null
}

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

/**
 * Meta refuses to turn the AI on for everyone without a payment method and
 * answers with the same 400 it gives for rejected content. For a change that
 * ends with the audience "everyone" (`isForEveryone`), exactly that 400 reads
 * as "payment required"; any other status or error keeps its own meaning.
 */
export const rejectionAsPaymentRequired = async <T>(
  run: () => Promise<T>,
  isForEveryone: () => boolean = () => true,
): Promise<T> => {
  try {
    return await run()
  } catch (error) {
    const cause = readMetaCause(error)
    if (
      error instanceof ChatbotXException &&
      error.code === META_BUSINESS_AGENT_ERROR_CODES.contentRejected &&
      cause?.metaStatus === 400 &&
      isForEveryone()
    ) {
      throw metaBusinessAgentPaymentRequiredException(cause.detail)
    }
    throw error
  }
}

/** `detail` is Meta's text, redacted and capped; it is the only part of Meta's body that leaves the service. */
export const metaBusinessAgentContentRejectedException = (
  detail: string | undefined,
) => {
  const safeDetail = sanitizeMetaDetail(detail)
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

export const metaBusinessAgentTestNumbersFullException = (max: number) => {
  const error = new ChatbotXException(
    `Meta allows at most ${max} test numbers on a number. Remove one first.`,
    META_BUSINESS_AGENT_ERROR_CODES.testNumbersFull,
    CONFLICT_STATUS,
  )
  error.data = { max }
  return error
}

/** The store connection is ChatbotX's own: it is changed only by connecting or disconnecting the store. */
export const metaBusinessAgentConnectorManagedException = () =>
  new ChatbotXException(
    "This connection is managed by ChatbotX and cannot be changed here",
    META_BUSINESS_AGENT_ERROR_CODES.connectorManaged,
    CONFLICT_STATUS,
  )

export const metaBusinessAgentNameTakenException = () =>
  new ChatbotXException(
    "A connection with this name already exists",
    META_BUSINESS_AGENT_ERROR_CODES.nameTaken,
    CONFLICT_STATUS,
  )

export const metaBusinessAgentFileTooLargeException = (maxBytes: number) => {
  const error = new ChatbotXException(
    "This file is larger than Meta accepts",
    META_BUSINESS_AGENT_ERROR_CODES.fileTooLarge,
    PAYLOAD_TOO_LARGE_STATUS,
  )
  error.data = { maxBytes }
  return error
}

export const metaBusinessAgentFileTypeUnsupportedException = (
  extensions: string,
) => {
  const error = new ChatbotXException(
    `Meta accepts only these file types: ${extensions}`,
    META_BUSINESS_AGENT_ERROR_CODES.fileTypeUnsupported,
    UNPROCESSABLE_STATUS,
  )
  error.data = { extensions }
  return error
}

export const metaBusinessAgentUploadNotFoundException = () =>
  new ChatbotXException(
    "Upload not found",
    META_BUSINESS_AGENT_ERROR_CODES.uploadNotFound,
    NOT_FOUND_STATUS,
  )

export const metaBusinessAgentTooManyUploadsException = () =>
  new ChatbotXException(
    "Too many uploads are still in progress. Wait for one to finish.",
    META_BUSINESS_AGENT_ERROR_CODES.tooManyUploads,
    TOO_MANY_REQUESTS_STATUS,
  )

export const metaBusinessAgentBudgetChangedException = () =>
  new ChatbotXException(
    "The usage limits changed elsewhere. Reload them and try again.",
    META_BUSINESS_AGENT_ERROR_CODES.budgetChanged,
    CONFLICT_STATUS,
  )

export const metaBusinessAgentBudgetInvalidException = (reason: string) => {
  const error = new ChatbotXException(
    `These usage limits are not valid: ${reason}`,
    META_BUSINESS_AGENT_ERROR_CODES.budgetInvalid,
    UNPROCESSABLE_STATUS,
  )
  error.data = { reason }
  return error
}

/** Meta answered with a shape this version does not understand. */
export const metaBusinessAgentUnexpectedResponseException = () =>
  new ChatbotXException(
    "Meta answered in a way ChatbotX does not understand. Try again later.",
    META_BUSINESS_AGENT_ERROR_CODES.unexpectedResponse,
    BAD_GATEWAY_STATUS,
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
  paymentRequired: () => metaBusinessAgentPaymentRequiredException(),
  contentRejected: (failure) =>
    withMetaCause(
      metaBusinessAgentContentRejectedException(failure.detail),
      failure,
    ),
  invalidRequest: (failure) =>
    withMetaCause(
      metaBusinessAgentContentRejectedException(failure.detail),
      failure,
    ),
  rateLimited: (failure) =>
    metaBusinessAgentRateLimitedException(failure.retryAfterSeconds),
  unavailable: metaBusinessAgentUnavailableException,
  invalidResponse: metaBusinessAgentUnavailableException,
}

/**
 * What survives of a failure whose operation carries a secret: only the status,
 * the code and the trace id. Meta's `detail` and `message` may echo what we sent
 * (an API key, a private key, a header value), so neither is kept, logged or
 * shown.
 */
const redactFailure = (
  failure: MetaBusinessAgentFailure,
): MetaBusinessAgentFailure =>
  Object.assign(new Error("Meta Business Agent call failed"), {
    name: FAILURE_NAME,
    code: failure.code,
    httpStatusCode: failure.httpStatusCode,
    fbTraceId: failure.fbTraceId,
    retryAfterSeconds: failure.retryAfterSeconds,
    outcomeUnknown: failure.outcomeUnknown,
  })

/**
 * Turns a Meta failure into the named error callers expose, never Meta's raw
 * body; the original goes to the log with its trace id. Anything that is not a
 * Meta failure is returned unchanged for the caller to rethrow. With `redact`
 * (operations that send a secret) the failure is reduced to
 * `{status, code, fbtraceId}` before it is logged or mapped.
 */
export const mapMetaBusinessAgentFailure = (
  error: unknown,
  operation: MetaBusinessAgentOperation,
  options: { redact?: boolean } = {},
): unknown => {
  if (!isMetaBusinessAgentFailure(error)) {
    return error
  }
  const failure = options.redact ? redactFailure(error) : error
  logger.warn(
    options.redact
      ? {
          fbtraceId: failure.fbTraceId,
          code: failure.code,
          status: failure.httpStatusCode,
          operation,
        }
      : {
          err: failure,
          fbtraceId: failure.fbTraceId,
          code: failure.code,
          operation,
        },
    "Meta Business Agent call failed",
  )
  return FAILURE_MAPPERS[failure.code](failure, operation)
}
