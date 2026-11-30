import type { WebhookEchoDetector } from "@chatbotx.io/sdk"
import { SMB_MESSAGE_ECHOES_FIELD } from "./smb-message-echo"
import { isRecord, readWebhookEntries } from "./value"

/** Conversation Routing delivers another app's thread on this change field. */
const STANDBY_FIELD = "standby"
/** Key of the echo list, in `smb_message_echoes` and `standby` changes alike. */
const MESSAGE_ECHOES_KEY = "message_echoes"

const isNonEmptyArray = (value: unknown): boolean =>
  Array.isArray(value) && value.length > 0

/** A standby change that carries echoes and no customer message or status. */
const isStandbyEchoChange = (value: unknown): boolean =>
  isRecord(value) &&
  isRecord(value.standby) &&
  isNonEmptyArray(value.standby[MESSAGE_ECHOES_KEY]) &&
  !isNonEmptyArray(value.standby.messages) &&
  !isNonEmptyArray(value.standby.statuses)

const isEchoChange = (change: unknown): boolean => {
  if (!isRecord(change)) {
    return false
  }
  if (change.field === SMB_MESSAGE_ECHOES_FIELD) {
    return true
  }
  return change.field === STANDBY_FIELD && isStandbyEchoChange(change.value)
}

const entryChanges = (entry: unknown): unknown[] =>
  isRecord(entry) && Array.isArray(entry.changes) ? entry.changes : []

/** Business-app (Coexistence) echoes and standby echoes. */
export const whatsappWebhookEcho: WebhookEchoDetector = {
  markers: [MESSAGE_ECHOES_KEY],
  isEchoOnly: (payload) => {
    const entries = readWebhookEntries(payload)
    return (
      entries.every(
        (entry) => isRecord(entry) && entryChanges(entry).every(isEchoChange),
      ) && entries.some((entry) => entryChanges(entry).length > 0)
    )
  },
}
