import {
  contactInboxService,
  handleRecoverySignal,
  type RecoverySignal,
} from "@chatbotx.io/business"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { logger } from "../lib/logger"
import { routingRefreshPorts } from "./routing"

type RecoveryRef = {
  workspaceId: string
  inboxId: string
  contactInboxId: string
  conversationId: string
  /** The row the caller already holds (a send job carries it); read when absent. */
  contactInbox?: ContactInboxModel
}

/**
 * Applies one recovery signal (see `handleRecoverySignal`): the channel side maps
 * what it saw (a 131070, a 2494191, a handover to us) to a neutral signal and
 * this is the one place that loads the thread and calls the handler. Nothing
 * is returned: the handler's effects are all the caller needs. A thread that is
 * gone is logged and skipped.
 */
export const recoverFromSignal = async (
  signal: RecoverySignal,
  ref: RecoveryRef,
): Promise<void> => {
  const contactInbox =
    ref.contactInbox ??
    (await contactInboxService.findByUncached({
      // Bound to the inbox the signal came from: a contact inbox of another inbox never matches.
      where: { id: ref.contactInboxId, inboxId: ref.inboxId },
    }))
  if (!contactInbox) {
    logger.warn(
      { contactInboxId: ref.contactInboxId, signal },
      "Recovery signal dropped: the contact inbox is gone",
    )
    return
  }
  await handleRecoverySignal(signal, {
    workspaceId: ref.workspaceId,
    inboxId: ref.inboxId,
    contactInbox,
    conversationId: ref.conversationId,
    ports: { queueRoutingRefresh: routingRefreshPorts.queueRoutingRefresh },
  })
}
