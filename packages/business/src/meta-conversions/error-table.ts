/**
 * Declared failures of the Conversions send, retry and setup services. Each code
 * is a stable contract: the API layers map it to their error sets, and the
 * per-event results of a batch carry the same `{ code, message }`. `message`
 * says how to fix it. `status` is the HTTP status a whole-request failure carries.
 */
export const metaConversionsErrors = {
  destinationRequired: {
    code: "destinationRequired",
    status: 422,
    message: "Choose a destination with destinationKey.",
  },
  destinationNotFound: {
    code: "destinationNotFound",
    status: 404,
    message: "This destination was not found in the workspace.",
  },
  destinationNotConnected: {
    code: "destinationNotConnected",
    status: 409,
    message: "Conversions API is not connected for this destination.",
  },
  idempotencyConflict: {
    code: "idempotencyConflict",
    status: 409,
    message:
      "This eventId was already used for a different event. Use a new eventId, or resend the identical event.",
  },
  eventNotAvailable: {
    code: "eventNotAvailable",
    status: 422,
    message: "This event is not available for this kind of customer.",
  },
  eventTooOld: {
    code: "eventTooOld",
    status: 422,
    message: "Meta no longer accepts an event this old.",
  },
  eventInFuture: {
    code: "eventInFuture",
    status: 422,
    message: "occurredAt cannot be in the future.",
  },
  customerRequired: {
    code: "customerRequired",
    status: 422,
    message: "Give the customer's email or phone, or an existing contact.",
  },
  customerAlreadyHashed: {
    code: "customerAlreadyHashed",
    status: 422,
    message:
      "Send the plain email or phone. ChatbotX hashes it for you; a pre-hashed value cannot be matched.",
  },
  emailInvalid: {
    code: "emailInvalid",
    status: 422,
    message: "The email address is not valid.",
  },
  phoneInvalid: {
    code: "phoneInvalid",
    status: 422,
    message: "The phone number is not valid for the workspace country.",
  },
  contactNotFound: {
    code: "contactNotFound",
    status: 404,
    message: "Contact not found.",
  },
  customerNotIdentifiable: {
    code: "customerNotIdentifiable",
    status: 422,
    message:
      "This contact has no email or phone to match an in-store sale. Add one, or pass customer.email or customer.phone.",
  },
  orderNotFound: {
    code: "orderNotFound",
    status: 404,
    message: "Order not found.",
  },
  orderFieldsConflict: {
    code: "orderFieldsConflict",
    status: 422,
    message:
      "orderNumber already fills value, currency and products. Send either orderNumber or those fields.",
  },
  valueInvalid: {
    code: "valueInvalid",
    status: 422,
    message: "A positive value such as 19.99 is required.",
  },
  currencyInvalid: {
    code: "currencyInvalid",
    status: 422,
    message: "Currency must be a valid 3-letter ISO 4217 code such as USD.",
  },
  eventIdentityRequired: {
    code: "eventIdentityRequired",
    status: 422,
    message:
      "Add an Event ID or an Order ID column, or turn on Allow duplicates: without one this row has no stable identity.",
  },
  orderIdInvalid: {
    code: "orderIdInvalid",
    status: 422,
    message: "The order id is too long.",
  },
  customNameRequired: {
    code: "customNameRequired",
    status: 422,
    message: "A custom event needs customName.",
  },
  testEventCodeInvalid: {
    code: "testEventCodeInvalid",
    status: 422,
    message: "Use the test code Events Manager shows under Test events.",
  },
  notRetryable: {
    code: "notRetryable",
    status: 409,
    message: "This event cannot be retried.",
  },
  notFound: {
    code: "notFound",
    status: 404,
    message: "Event not found.",
  },
  sampleCustomerRequired: {
    code: "sampleCustomerRequired",
    status: 422,
    message:
      "Choose the customer the test is about: pass messagingId or contact (id:, phone: or email:).",
  },
  contactNoConversation: {
    code: "contactNoConversation",
    status: 422,
    message:
      "This contact can't be used for a test: they have no conversation with this destination that Meta can match (a WhatsApp customer needs a click-to-WhatsApp ad click; a Messenger or Instagram customer must have chatted there). Pass another contact.",
  },
  invalidToken: {
    code: "invalidToken",
    status: 422,
    message:
      "Meta rejected the dataset ID or access token. Check both in Events Manager.",
  },
  clickIdMissing: {
    code: "metaCapiClickIdMissing",
    status: 409,
    message:
      "WhatsApp events need a click-to-WhatsApp ad click id, which this contact does not have",
  },
  eventSelectionInvalid: {
    code: "eventSelectionInvalid",
    status: 422,
    message: "Send exactly one of eventName or event.",
  },
  testBatchTooLarge: {
    code: "testBatchTooLarge",
    status: 422,
    message: "A test send takes at most 10 events.",
  },
  testEventFailed: {
    code: "testEventFailed",
    status: 422,
    message: "Meta rejected the test event.",
  },
  orderEventAlreadySent: {
    code: "orderEventAlreadySent",
    status: 409,
    message:
      "This order's event is already with this destination: it was sent, is still being delivered, or may have reached Meta. To send it again on purpose, resend that event (Meta Conversions API events only) or set the workspace's order event de-dup to perSource. An event that failed before reaching Meta, was skipped or was a test is replaced automatically by the next send.",
  },
  dryRunNotIdempotent: {
    code: "dryRunNotIdempotent",
    status: 422,
    message:
      "A dry run reserves nothing, so send it without an Idempotency-Key header.",
  },
  testNotIdempotent: {
    code: "testNotIdempotent",
    status: 422,
    message:
      "A test send reserves nothing, so send it without an Idempotency-Key header.",
  },
  rateLimited: {
    code: "rateLimited",
    status: 429,
    message: "Too many attempts. Try again in a minute.",
  },
  // Same code as `notRetryable`: the event was replaced, so it is not retryable or resendable.
  orderEventSentAgain: {
    code: "notRetryable",
    status: 409,
    message:
      "This order's event was sent again by a newer event, so this one is kept for history only.",
  },
  channelUnsupported: {
    code: "channelUnsupported",
    status: 422,
    message: "This channel does not support Meta Conversions API.",
  },
} as const satisfies Record<
  string,
  { code: string; status: number; message: string }
>

export type MetaConversionsErrorKey = keyof typeof metaConversionsErrors

/**
 * Declared failures of a manual signal. Each code is a stable contract the API
 * layers map to their error sets; `status` is the HTTP status they carry.
 */
export const metaCapiManualErrors = {
  signalNotManual: {
    code: "metaCapiSignalNotManual",
    status: 422,
    message: "This event cannot be sent manually",
  },
  channelUnsupported: {
    code: "metaCapiChannelUnsupported",
    status: 422,
    message: "This channel does not support Meta Conversions API events",
  },
  notConnected: {
    code: "metaCapiNotConnected",
    status: 409,
    message: "Meta Conversions API is not connected for this channel",
  },
  reconnectRequired: {
    code: "metaCapiReconnectRequired",
    status: 409,
    message: "Meta Conversions API must be reconnected for this channel",
  },
  clickIdMissing: metaConversionsErrors.clickIdMissing,
  valueInvalid: {
    code: "metaCapiValueInvalid",
    status: 422,
    message: "A positive value such as 19.99 is required",
  },
  currencyInvalid: {
    code: "metaCapiCurrencyInvalid",
    status: 422,
    message: "Currency must be a valid 3-letter ISO 4217 code such as USD",
  },
  orderIdInvalid: {
    code: "metaCapiOrderIdInvalid",
    status: 422,
    message: "The order id must be 1 to 200 characters",
  },
  identifierRequired: {
    code: "metaCapiIdentifierRequired",
    status: 422,
    message: "An email or a phone number is required",
  },
  emailInvalid: {
    code: "metaCapiEmailInvalid",
    status: 422,
    message: "The email address is not valid",
  },
  phoneInvalid: {
    code: "metaCapiPhoneInvalid",
    status: 422,
    message: "The phone number is not valid for the workspace country",
  },
  idempotencyKeyConflict: {
    code: "metaCapiEventIdempotencyKeyConflict",
    status: 409,
    message: "This idempotency key was already used for a different event",
  },
} as const satisfies Record<
  string,
  { code: string; status: number; message: string }
>

export type MetaCapiManualErrorKey = keyof typeof metaCapiManualErrors
