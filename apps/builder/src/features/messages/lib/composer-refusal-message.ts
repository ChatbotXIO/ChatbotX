import type { AttachmentUploadInvalidReason } from "@chatbotx.io/database/partials"
import {
  formatInboxLimit,
  type InboxAttachmentRefusal,
} from "@chatbotx.io/utils/inbox-attachment-rules"
import type { ComposerFileRefusal } from "./composer-draft"

/** A translation key under `messages.attachments` and its values. */
export type ComposerMessage = {
  key: string
  values: Record<string, string | number>
}

const KEY_PREFIX = "messages.attachments"

const rulesRefusalValues = (
  refusal: InboxAttachmentRefusal,
  channel: string,
): ComposerMessage["values"] => {
  switch (refusal.reason) {
    case "attachmentsNotSupported":
      return { channel }
    case "kindNotSupported":
      return { name: refusal.fileName, channel }
    case "formatNotSupported":
      return {
        name: refusal.fileName,
        channel,
        formats: refusal.formats.join(", "),
      }
    case "fileTooLarge":
      return {
        name: refusal.fileName,
        channel,
        limit: formatInboxLimit(refusal.maxBytes),
      }
    case "tooManyAttachments":
    case "tooManyMessages":
      return { channel, max: refusal.max }
    case "singleMessageOnly":
      return {}
    default:
      return refusal satisfies never
  }
}

/** The refusal of a channel rule, worded for the member (the channel's label is already translated). */
export const rulesRefusalMessage = (
  refusal: InboxAttachmentRefusal,
  channel: string,
): ComposerMessage => ({
  key: `${KEY_PREFIX}.refusal.${refusal.reason}`,
  values: rulesRefusalValues(refusal, channel),
})

/** A file refused when it was added: empty, or against the channel's rules. */
export const fileRefusalMessage = (
  refusal: ComposerFileRefusal,
  channel: string,
): ComposerMessage =>
  refusal.reason === "empty"
    ? {
        key: `${KEY_PREFIX}.refusal.empty`,
        values: { name: refusal.fileName },
      }
    : rulesRefusalMessage(refusal.refusal, channel)

/** Why the server refused an upload of a message, in a member's words. */
export const uploadInvalidMessage = (
  reason: AttachmentUploadInvalidReason,
): ComposerMessage => ({
  key: `${KEY_PREFIX}.uploadInvalid.${reason}`,
  values: {},
})
