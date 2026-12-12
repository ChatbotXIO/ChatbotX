import {
  ChatbotXException,
  connectionProviderUnavailableException,
} from "@chatbotx.io/business/errors"
import { TwilioApiError, TwilioAuthError } from "@chatbotx.io/twilio"
import { logger } from "@/lib/log"

export const TWILIO_AUTH_FAILED = "TWILIO_AUTH_FAILED"

const HTTP_SERVER_ERROR_MIN = 500
const HTTP_TOO_MANY_REQUESTS = 429

export const twilioAuthFailedException = () =>
  new ChatbotXException(
    "Twilio rejected the Account SID or Auth Token.",
    TWILIO_AUTH_FAILED,
    422,
  )

const isAbortOrTimeout = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === "TimeoutError" || error.name === "AbortError")

/** Twilio failures become typed errors; the Auth Token never reaches a message or log. */
export const toTypedTwilioError = (error: unknown): unknown => {
  if (error instanceof ChatbotXException) {
    return error
  }
  if (error instanceof TwilioAuthError) {
    return twilioAuthFailedException()
  }
  // fetch rejects with a TypeError on a network failure, and with a
  // DOMException named TimeoutError / AbortError when the Twilio client's
  // AbortSignal.timeout fires (a DOMException is not a TypeError).
  if (
    error instanceof TypeError ||
    isAbortOrTimeout(error) ||
    (error instanceof TwilioApiError &&
      (error.status === HTTP_TOO_MANY_REQUESTS ||
        error.status >= HTTP_SERVER_ERROR_MIN))
  ) {
    logger.warn({ err: error }, "Twilio unavailable while connecting")
    return connectionProviderUnavailableException(502)
  }
  if (error instanceof TwilioApiError) {
    return new ChatbotXException(`Twilio error: ${error.message}`)
  }
  return error
}
