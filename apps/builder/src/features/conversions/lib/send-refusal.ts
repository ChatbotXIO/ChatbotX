import {
  metaCapiManualErrors,
  metaConversionsErrors,
} from "@chatbotx.io/business/meta-conversions/error-table"
import {
  refusalLookup,
  sharedRefusalMessageKey,
  sharedRefusalRows,
} from "./refusals"

/**
 * The reasons a send, a check or a test can be refused for, as the member reads
 * them. The server answers with the stable error `code`; the browser words it
 * itself (invariant 7), so no English from the server reaches the UI.
 */
const sendRefusals = [
  "valueInvalid",
  "currencyInvalid",
  "identifierInvalid",
  "destinationNotConnected",
  "channelUnsupported",
  "noClickId",
  "orderNotFound",
  "orderEventAlreadySent",
  "eventTooOld",
  "eventInFuture",
  "testEventCodeInvalid",
  "testEventFailed",
  "noConversation",
  "contactNotFound",
  "contactNoConversation",
  "orderNumberNotAllowed",
  "rateLimited",
  "destinationChanged",
  "generic",
] as const
export type SendRefusal = (typeof sendRefusals)[number]

/**
 * Which of the two 404s of a chat send it is, carried as the error's `data.reason`:
 * the customer is not there (or outside the member's scope), or has no conversation.
 */
export const notFoundReason = {
  contact: "contactNotFound",
  conversation: "noConversation",
} as const

/** Raised by the action when the destination the dialog showed is no longer the customer's latest. */
export const DESTINATION_CHANGED_CODE = "destinationChanged"
/** Raised by the actions when an order number is sent without the `ecommerce` permission. */
export const ORDER_NUMBER_NOT_ALLOWED_CODE = "orderNumberNotAllowed"
export const NOT_FOUND_CODE = "notFound"
export const CONTACT_NOT_FOUND_CODE = metaConversionsErrors.contactNotFound.code

const refusals = refusalLookup<SendRefusal>([
  ...sharedRefusalRows,
  [metaConversionsErrors.valueInvalid.code, "valueInvalid"],
  [metaCapiManualErrors.valueInvalid.code, "valueInvalid"],
  [metaConversionsErrors.currencyInvalid.code, "currencyInvalid"],
  [metaCapiManualErrors.currencyInvalid.code, "currencyInvalid"],
  [metaConversionsErrors.emailInvalid.code, "identifierInvalid"],
  [metaCapiManualErrors.emailInvalid.code, "identifierInvalid"],
  [metaConversionsErrors.phoneInvalid.code, "identifierInvalid"],
  [metaCapiManualErrors.phoneInvalid.code, "identifierInvalid"],
  [metaCapiManualErrors.identifierRequired.code, "identifierInvalid"],
  [metaConversionsErrors.customerRequired.code, "identifierInvalid"],
  [metaConversionsErrors.customerAlreadyHashed.code, "identifierInvalid"],
  [metaConversionsErrors.customerNotIdentifiable.code, "identifierInvalid"],
  [metaCapiManualErrors.notConnected.code, "destinationNotConnected"],
  [metaCapiManualErrors.reconnectRequired.code, "destinationNotConnected"],
  [metaConversionsErrors.channelUnsupported.code, "channelUnsupported"],
  [metaCapiManualErrors.channelUnsupported.code, "channelUnsupported"],
  [metaConversionsErrors.clickIdMissing.code, "noClickId"],
  [metaConversionsErrors.orderNotFound.code, "orderNotFound"],
  [metaConversionsErrors.orderEventAlreadySent.code, "orderEventAlreadySent"],
  [metaConversionsErrors.eventTooOld.code, "eventTooOld"],
  [metaConversionsErrors.eventInFuture.code, "eventInFuture"],
  [metaConversionsErrors.contactNotFound.code, "contactNotFound"],
  [metaConversionsErrors.contactNoConversation.code, "contactNoConversation"],
  // The chat action says which 404 it is (`notFoundReason`); a bare one, such as a
  // replayed key whose event is gone, is a failure the member can only retry.
  [NOT_FOUND_CODE, "generic"],
  [notFoundReason.conversation, "noConversation"],
  [ORDER_NUMBER_NOT_ALLOWED_CODE, "orderNumberNotAllowed"],
  [DESTINATION_CHANGED_CODE, "destinationChanged"],
])

/** The refusal an error `code` stands for; a code that is not a declared refusal is `generic`. */
export const sendRefusalOf = (code: string): SendRefusal =>
  refusals.of(code) ?? "generic"

/** Whether `code` is a refusal the member can be told about in words, rather than an unexpected failure. */
export const isDeclaredRefusalCode = refusals.has

/** The message of each refusal: said before or at a send, so none of them claims something was already attempted. A few reuse the wording a failed event already has. */
export const sendRefusalMessageKey = {
  valueInvalid: "conversions.send.refusals.valueInvalid",
  currencyInvalid: "conversions.send.refusals.currencyInvalid",
  identifierInvalid: "conversions.send.refusals.identifierInvalid",
  destinationNotConnected: sharedRefusalMessageKey.destinationNotConnected,
  channelUnsupported: "conversions.send.refusals.channelUnsupported",
  noClickId: "conversions.send.refusals.noClickId",
  orderNotFound: "conversions.send.refusals.orderNotFound",
  orderEventAlreadySent: "conversions.send.result.alreadySent",
  eventTooOld: "conversions.send.refusals.eventTooOld",
  eventInFuture: "conversions.send.refusals.eventInFuture",
  testEventCodeInvalid: sharedRefusalMessageKey.testEventCodeInvalid,
  testEventFailed: sharedRefusalMessageKey.testEventFailed,
  noConversation: "conversions.send.customer.noConversation",
  contactNotFound: sharedRefusalMessageKey.contactNotFound,
  contactNoConversation: sharedRefusalMessageKey.contactNoConversation,
  orderNumberNotAllowed: "conversions.send.refusals.orderNumberNotAllowed",
  rateLimited: sharedRefusalMessageKey.rateLimited,
  destinationChanged: "conversions.send.refusals.destinationChanged",
  generic: "conversions.error.actionFailed",
} as const satisfies Record<SendRefusal, string>
