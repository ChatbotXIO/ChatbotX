/**
 * The idempotency key of an event a caller names itself (the offline API's `eventId`,
 * a file import's Event ID or order): scoped by the Meta resource of the destination
 * (Page, Instagram account, WABA), so deleting and reconnecting the channel never
 * frees a key, and shared by the API and the import, so one external sale sent
 * through both is one conversion. The same id on another destination is another event,
 * except that WhatsApp numbers of one WABA share the dataset at Meta and so share their
 * keys: a replay that returns another number's stored event says which one stored it.
 */
export const externalEventSourceKey = (
  metaResourceId: string,
  eventId: string,
): string => `ext:${metaResourceId}:${eventId}`

/** The key of a resend a caller made idempotent: one copy per original event and operation key. */
export const resendSourceKey = (
  originalEventId: string,
  operationKeyHash: string,
): string => `resend:${originalEventId}:${operationKeyHash}`
