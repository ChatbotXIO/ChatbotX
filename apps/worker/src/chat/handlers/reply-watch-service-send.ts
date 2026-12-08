import { clearWatchOnReply } from "@chatbotx.io/business"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { logger } from "../../lib/logger"

/**
 * Our own Service send was accepted on a thread: a person (or the bot) answered
 * the customer, so a pending or flagged "no reply seen" watch no longer applies.
 * The row says whether a watch exists, so a thread without one costs nothing.
 * `dispatchedAt` (captured before the channel call) is the reply's time, and the
 * CAS only clears a watch that started BEFORE it. A template never answers a
 * watch, and the send already happened, so a failure here is only logged.
 */
export const clearReplyWatchAfterServiceSend = async (props: {
  workspaceId: string
  contactInbox: Pick<ContactInboxModel, "id" | "aiReplyWatchOutcome">
  isTemplateMessage: boolean
  dispatchedAt: Date
}): Promise<void> => {
  const { contactInbox } = props
  // Only a pending or flagged watch can be cleared: no watch, or a settled one, costs no write.
  const { aiReplyWatchOutcome: outcome } = contactInbox
  if (
    props.isTemplateMessage ||
    !(outcome === "pending" || outcome === "flagged")
  ) {
    return
  }
  try {
    await clearWatchOnReply({
      workspaceId: props.workspaceId,
      contactInboxId: contactInbox.id,
      reply: { echoKind: "service", providerTimestamp: props.dispatchedAt },
    })
  } catch (err) {
    logger.warn(
      { err, contactInboxId: contactInbox.id },
      "Unable to clear the reply watch after a service send",
    )
  }
}
