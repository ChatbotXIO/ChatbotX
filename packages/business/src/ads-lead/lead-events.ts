import { contactInboxRepository } from "@chatbotx.io/database/repositories"
import { emitLeadReceived } from "@chatbotx.io/events"

/**
 * Tells the workspace's triggers that a lead arrived. Only a lead linked to a contact can start a
 * trigger (a trigger runs for a contact). It throws when the queue is down: the receipt worker
 * calls it as a step before the lead is completed, so the receipt is retried and the trigger is
 * never lost; the queued job id is the lead's event id, so a repeat while it is queued is dropped.
 * `contactInboxId` is the inbox the lead's contact came in through, so actions that start a flow or
 * send a conversion act on it and not on the contact's most recently active inbox.
 */
export const announceLeadReceived = async (input: {
  workspaceId: string
  leadId: string
  contactId: string | null
  contactInboxId?: string
  network: string
  /** The ad network the lead's ad belongs to (a conversation lead has none of its own). */
  adNetwork: string | null
  source: "form" | "conversation"
  formId: string | null
  adId: string | null
  adAccountId?: string | null
}): Promise<void> => {
  if (!input.contactId) {
    return
  }
  await emitLeadReceived(
    input.workspaceId,
    input.contactId,
    {
      leadId: input.leadId,
      network: input.network,
      adNetwork: input.adNetwork,
      source: input.source,
      formId: input.formId,
      adId: input.adId,
      ...(input.adAccountId ? { adAccountId: input.adAccountId } : {}),
    },
    input.contactInboxId,
  )
}

/** The contact inbox of a person on a Page, by the Page's inbox and the person's id on it. */
export const findContactInboxIdBySource = async (input: {
  inboxId: string
  sourceId: string
}): Promise<string | undefined> => {
  const [row] = await contactInboxRepository.findByInboxAndSourceIds({
    inboxId: input.inboxId,
    sourceIds: [input.sourceId],
  })
  return row?.id
}
