import {
  contactInboxService,
  flagThreadForPerson,
  type OwnerEvidence,
  resolveAutoTake,
} from "@chatbotx.io/business"
import { logger } from "../lib/logger"
import { metaBusinessAgentWorkerRequest, routingRefreshPorts } from "./routing"

type AgentOffTakeInput = {
  workspaceId: string
  inboxId: string
  contactInboxId: string
  /** The stored standby copy of the customer's message. */
  messageId: string
  /** When that message arrived: the 24 h evidence window ends here. */
  customerMessageAt: Date
  /** The last owner ChatbotX observed on the thread. */
  evidence: OwnerEvidence
}

/**
 * The gate before an automatic take while the agent is off (D1): the one
 * owner-evidence rule plus the routing-snapshot check (`resolveAutoTake`),
 * instead of the old "the label says the AI holds it". "Unclear whose chat it is:
 * take it back; clear: handle it correctly."
 *
 * - take: the caller takes;
 * - a clear other owner: no take, nothing else (a person can still use Take over);
 * - a take that evidence allows but ChatbotX's own routing state blocks (stale
 *   snapshot, missing role, suspension): no take, and the thread is flagged so a
 *   person answers.
 */
export const authorizeAgentOffTake = async (
  input: AgentOffTakeInput,
): Promise<boolean> => {
  const request = metaBusinessAgentWorkerRequest(input)
  const resolution = await resolveAutoTake({
    request,
    ports: routingRefreshPorts,
    evidence: input.evidence,
    customerMessageAt: input.customerMessageAt,
  })
  if (resolution.take) {
    return true
  }
  logger.info(
    {
      contactInboxId: input.contactInboxId,
      reason: resolution.reason,
      isFlagged: resolution.isFlagged,
    },
    "Agent-off take-back not taken",
  )
  if (resolution.isFlagged) {
    const contactInbox = await contactInboxService.findByUncached({
      where: { id: input.contactInboxId, inboxId: input.inboxId },
    })
    if (contactInbox) {
      await flagThreadForPerson({
        workspaceId: input.workspaceId,
        contactInboxId: input.contactInboxId,
        contactInbox,
        messageId: input.messageId,
        messageAt: input.customerMessageAt,
      })
    }
  }
  return false
}
