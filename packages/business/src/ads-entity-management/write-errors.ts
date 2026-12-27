import { ChatbotXException } from "../errors"

/**
 * What a replayed write request throws. The codes are the ones the public
 * API's idempotency middleware answers (`possibleIdempotencyErrors`), so a
 * caller handles both layers the same way.
 */
export const adsWriteErrors = {
  keyReused: {
    code: "idempotencyKeyReused",
    status: 422,
    message: "This Idempotency-Key was already used with a different request",
  },
  inProgress: {
    code: "idempotencyKeyConflict",
    status: 409,
    message: "A request with this Idempotency-Key is still in progress",
  },
} as const

export const adsWriteException = (
  key: keyof typeof adsWriteErrors,
): ChatbotXException => {
  const { code, status, message } = adsWriteErrors[key]
  return new ChatbotXException(message, code, status)
}
