import type { MetaBusinessAgentChannel } from "@chatbotx.io/utils/channel"
import type { ConsumerIdentities, MetaBusinessAgentTarget } from "../target"

type MetaBusinessAgentTargetRef = {
  workspaceId: string
  inboxId: string
}

/** The identity columns of a contact's connection to the inbox. */
type ContactInboxIdentity = {
  sourceId: string
  sourceUserId: string | null
  sourceUsername: string | null
}

/**
 * What automatic take-back needs to know about the channel's routing, read from
 * stored data (no provider call): whether this app may take a thread, how old
 * that answer is, and whether Meta refused a take.
 */
export type TakeCapabilityState = {
  /** When the stored answer was last obtained; `null` = never checked. */
  checkedAt: Date | null
  /** A failed check newer than `checkedAt` makes the answer untrustworthy. */
  lastSyncFailedAt: Date | null
  /** Routing is on and this app holds the role that may take a thread. */
  canTake: boolean
  /** The roles this app holds on the number; a thread one of them owns is ours. */
  heldRoles: string[]
  /** The business granted this app listen-only (standby) access. */
  isStandbyGranted: boolean
  /** Set after Meta refused a take for a missing role; `null` = not suspended. */
  suspendedAt: Date | null
}

/** The channel side of Meta's agent: where it is configured and with which token. */
export interface MetaBusinessAgentAdapter<
  TChannel extends MetaBusinessAgentChannel = MetaBusinessAgentChannel,
> {
  /** Records that a routing check failed (e.g. timed out), so the stored answer reads as not fresh. */
  markRoutingSyncFailed(
    ref: MetaBusinessAgentTargetRef & { failedAt: Date },
  ): Promise<void>
  /** The stored routing answer for take-back; `null` when the inbox has no connected channel row. */
  readTakeCapability(
    ref: MetaBusinessAgentTargetRef,
  ): Promise<TakeCapabilityState | null>
  /** All the identities the channel stores for a contact, for the test-number comparison. */
  resolveConsumerIdentities(identity: ContactInboxIdentity): ConsumerIdentities
  /** `null` when the inbox has no connected channel row of this kind. */
  resolveTarget(
    ref: MetaBusinessAgentTargetRef,
  ): Promise<Extract<MetaBusinessAgentTarget, { channel: TChannel }> | null>
  /** Stops automatic take-back until a successful refresh shows the role again. */
  suspendAutoTake(
    ref: MetaBusinessAgentTargetRef & { suspendedAt: Date },
  ): Promise<void>
}
