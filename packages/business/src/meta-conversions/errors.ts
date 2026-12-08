import type {
  AlreadySent,
  AlreadySentResult,
} from "../conversions/order-occurrence"
import { DeclaredRequestError, declaredErrorBody } from "../declared-error"
import {
  type MetaConversionsErrorKey,
  metaConversionsErrors,
} from "./error-table"

export {
  type MetaConversionsErrorKey,
  metaConversionsErrors,
} from "./error-table"

/** The `{ code, message }` a per-event result carries. */
export type MetaConversionsErrorBody = {
  code: string
  message: string
}

export const metaConversionsErrorBody = (
  key: MetaConversionsErrorKey,
  message?: string,
): MetaConversionsErrorBody =>
  declaredErrorBody(metaConversionsErrors, key, message)

/** Thrown for a failure of the whole request; per-event failures are results. */
export class MetaConversionsRequestError extends DeclaredRequestError<MetaConversionsErrorKey> {
  constructor(key: MetaConversionsErrorKey, message?: string) {
    super(metaConversionsErrors, key, message)
  }
}

/** Whether `error` is the declared Conversions failure `key`. */
export const isMetaConversionsError = (
  error: unknown,
  key: MetaConversionsErrorKey,
): boolean => error instanceof MetaConversionsRequestError && error.key === key

/** The refusal text naming the event that holds the order's occurrence. */
export const orderEventAlreadySentMessage = (
  alreadySent: AlreadySentResult,
): string =>
  alreadySent.eventId
    ? `${metaConversionsErrors.orderEventAlreadySent.message} It was sent by ${alreadySent.by} as ${alreadySent.eventId}.`
    : `${metaConversionsErrors.orderEventAlreadySent.message} An earlier event of the same order in this file holds it.`

/** The refusal text of a retry or resend of an event that a newer event replaced. */
export const orderEventSentAgainMessage = (newer: AlreadySent): string =>
  `${metaConversionsErrors.orderEventSentAgain.message} The newer event is ${newer.eventId}.`

/** A manual send of an order's event that `oncePerOrder` refused: it names who sent it and as which event. */
export const orderEventAlreadySentError = (
  alreadySent: AlreadySent,
): MetaConversionsRequestError => {
  const error = new MetaConversionsRequestError(
    "orderEventAlreadySent",
    orderEventAlreadySentMessage(alreadySent),
  )
  error.data = { by: alreadySent.by, eventId: alreadySent.eventId }
  return error
}
