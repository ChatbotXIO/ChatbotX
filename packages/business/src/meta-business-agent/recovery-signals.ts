import { toThreadControlTimestamp } from "@chatbotx.io/database/partials"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { threadControlService } from "../thread-control/service"
import { META_BUSINESS_AGENT_ADAPTERS } from "./adapters"
import { queueRefreshQuietly, type RoutingRefreshPorts } from "./auto-take"
import { clearWatchOnOwnershipChange } from "./reply-watch"
import { findTarget } from "./runtime"

/**
 * The recovery table (what ChatbotX does when the routing disagrees with what it
 * believed). The channel side maps its own signals (a WhatsApp send error 131070,
 * a take error 2494191, a webhook) onto these neutral ones and calls the one
 * handler; the effects live here, so a new channel adds a mapping, not a rule.
 *
 * Two rows of the table need no handler: `control_taken` from us is recorded by
 * the ordinary event path (the label is stored as `metaEvent` and the thread
 * leaves `owned`, which is what cancels a pending replay), and a stale snapshot
 * is the gate's own fail-closed answer (`resolveAutoTake`).
 */
const RECOVERY_SIGNALS = [
  "serviceSendRejectedNotOwner",
  "takeRefusedNoRole",
  "controlPassedToUs",
] as const
export type RecoverySignal = (typeof RECOVERY_SIGNALS)[number]

type RecoveryInput = {
  workspaceId: string
  inboxId: string
  contactInbox: ContactInboxModel
  conversationId: string
  /** Only the refresh a recovery queues is needed from the ports. */
  ports: Pick<RoutingRefreshPorts, "queueRoutingRefresh">
  now?: Date
}

type RecoveryHandler = (input: RecoveryInput) => Promise<void>

/** Records a transition that leaves the thread with an owner we cannot name. */
const recordOwnerUnknown = (input: RecoveryInput): Promise<unknown> =>
  threadControlService.recordEvent({
    workspaceId: input.workspaceId,
    inbox: { id: input.inboxId, threadControlSeenAt: null },
    contactInbox: input.contactInbox,
    conversationId: input.conversationId,
    event: "serviceRejected",
    ownerRole: null,
    // No role is named, so none is claimed: the old label no longer describes the thread.
    ownerRoleProvenance: null,
    occurredAt: toThreadControlTimestamp(input.now ?? new Date()),
  })

const RECOVERY_HANDLERS: Record<RecoverySignal, RecoveryHandler> = {
  // 131070 on a Service send (also given for an idle thread): "not ours, owner
  // unknown"; stop retrying, and look at the roles again.
  serviceSendRejectedNotOwner: async (input) => {
    await recordOwnerUnknown(input)
    await queueRefreshQuietly(
      { workspaceId: input.workspaceId, inboxId: input.inboxId },
      input.ports,
    )
  },
  // 2494191 on a take: the number lacks the role. Suspend automatic takes until
  // a refresh shows it again. Never retried by sending.
  takeRefusedNoRole: async (input) => {
    const target = await findTarget(input)
    if (target) {
      await META_BUSINESS_AGENT_ADAPTERS[target.channel].suspendAutoTake({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        suspendedAt: input.now ?? new Date(),
      })
    }
    await queueRefreshQuietly(
      { workspaceId: input.workspaceId, inboxId: input.inboxId },
      input.ports,
    )
  },
  // The thread was handed to us: nobody is being waited on any more.
  controlPassedToUs: async (input) => {
    await clearWatchOnOwnershipChange({
      workspaceId: input.workspaceId,
      contactInboxId: input.contactInbox.id,
    })
  },
}

export const handleRecoverySignal = (
  signal: RecoverySignal,
  input: RecoveryInput,
): Promise<void> => RECOVERY_HANDLERS[signal](input)
