import { adsConversionService } from "@chatbotx.io/business"
import { isAdsEligibleChannel } from "@chatbotx.io/business/ads-conversion/channel-fields"
import { retryFencedWrite } from "@chatbotx.io/business/meta-conversions/send-error-policy"
import type {
  ContactInboxModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import { logger } from "../../lib/logger"

export type RecordTemplateSentInput = {
  workspaceId: string
  contactInbox: Pick<ContactInboxModel, "id" | "contactId" | "channel">
  templateId: string
  /** The outgoing message the template was recorded as: the occurrence's identity and time. */
  message: Pick<MessageModel, "id" | "createdAt">
}

/**
 * Stores the Auto send `templateSent` occurrence of a template the provider just
 * accepted (shared by the WhatsApp and Messenger template senders). The message
 * row was written before the send and the send is an external effect, so there is
 * no transaction to share: the occurrence is stored right after acceptance, with a
 * few retries. It never throws: the template is already delivered, and failing the
 * job would send it again. A failure after the retries is logged at error with the
 * message id, the one case where an occurrence can be lost.
 *
 * The message id is the occurrence id, so a retried or redelivered job that gets
 * here again lands on the same key: a rule is never sent twice for one send.
 */
export async function recordTemplateSent(
  input: RecordTemplateSentInput,
): Promise<void> {
  const { workspaceId, contactInbox, templateId, message } = input
  if (!isAdsEligibleChannel(contactInbox.channel)) {
    return
  }
  try {
    await retryFencedWrite(() =>
      adsConversionService.recordRuleOccurrencesNow({
        workspaceId,
        subjects: [
          {
            contactId: contactInbox.contactId,
            contactInboxId: contactInbox.id,
            occurredAt: message.createdAt,
            occurrenceId: message.id,
            occurrence: { type: "templateSent", templateId },
          },
        ],
      }),
    )
  } catch (err) {
    logger.error(
      { err, workspaceId, templateId, messageId: message.id },
      "Could not store the template-sent conversion occurrence for a delivered template",
    )
  }
}
