import { resolveAdReferral } from "@chatbotx.io/business/ads-conversion/channel-fields"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  MESSAGE_SYNC_IN_PROGRESS_CODE,
  resyncConversationMessages,
} from "@chatbotx.io/channel-registry/coexist/contact-resync"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { isMessageResyncChannel } from "@chatbotx.io/utils/channel"
import {
  enqueueConversationMessageResync,
  type LowJobResyncConversationMessages,
} from "@chatbotx.io/worker-config"
import { logger } from "../../../lib/logger"

/**
 * A Click-to-Messenger / Click-to-Instagram ad answers the customer by itself
 * (greeting, FAQ replies) and Meta sends no webhook for those replies, so the
 * inbox only has the customer's side. Each new message of a contact who came
 * from a paid ad schedules a debounced read-back of the thread, which stores
 * those replies a few seconds after Meta sent them.
 *
 * Best-effort: a failed enqueue is logged, never thrown, so it cannot fail
 * (and redeliver) the message the customer sent.
 *
 * Known gap of BullMQ's debounce: a message arriving after the delay ran out
 * but before a worker picked the job up is folded into that job, which may then
 * run before Meta's reply to it; the next customer message catches it up.
 */
export const scheduleAdConversationResync = async (props: {
  workspaceId: string
  conversationId: string
  contactInbox: Pick<ContactInboxModel, "id" | "contactId" | "channel">
  /** The message's own referral, else the contact inbox's last ad. */
  referral: Parameters<typeof resolveAdReferral>[0]
}): Promise<void> => {
  const { contactInbox } = props
  if (
    !(
      isMessageResyncChannel(contactInbox.channel) &&
      resolveAdReferral(props.referral)
    )
  ) {
    return
  }
  try {
    await enqueueConversationMessageResync({
      workspaceId: props.workspaceId,
      conversationId: props.conversationId,
      contactId: contactInbox.contactId,
      contactInboxId: contactInbox.id,
    })
  } catch (err) {
    logger.warn(
      { err, contactInboxId: contactInbox.id },
      "[adConversationResync] Could not schedule the thread read-back",
    )
  }
}

/**
 * The `low` job: reads back the newest page of the thread. A refusal (expired
 * token, inbox gone) ends this run at warn, not retried: retrying cannot change
 * it, and the next customer message schedules another run. A sync already
 * running (a manual one) may have read the thread before the ad's reply, so
 * that refusal is retried once it is over, like any other failure.
 */
export const runAdConversationResync = async (
  data: LowJobResyncConversationMessages["data"],
): Promise<void> => {
  try {
    await resyncConversationMessages({
      workspaceId: data.workspaceId,
      conversation: { id: data.conversationId, contactId: data.contactId },
      contactInboxId: data.contactInboxId,
      depth: "recent",
    })
  } catch (err) {
    if (
      !(err instanceof ChatbotXException) ||
      err.code === MESSAGE_SYNC_IN_PROGRESS_CODE
    ) {
      throw err
    }
    logger.warn(
      { err, contactInboxId: data.contactInboxId, code: err.code },
      "[adConversationResync] Thread read-back refused",
    )
  }
}
