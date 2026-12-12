import type { DatabaseClient } from "@chatbotx.io/database/client"
import { lockFirstCustomerMessage } from "@chatbotx.io/database/repositories"
import type { ConversationModel } from "@chatbotx.io/database/types"
import { logger } from "../logger"
import { contactActivityEnv } from "./keys"
import { type ContactActivityEntry, contactActivityService } from "./service"
import type { WebTouchReference } from "./web-touch"

/**
 * What a contact message carried that can make it the contact's origin. The
 * ad activity of the message is not part of it: the ad-touch writer produces
 * it while the message is recorded.
 */
export type InboundOriginInput = {
  /**
   * The conversation as the caller loaded it. Both fields are a snapshot that
   * can only be stale in one direction: `sourceId` never changes, and
   * `firstCustomerMessageAt` only moves earlier, so a message later than it is
   * never the earliest.
   */
  conversation: Pick<ConversationModel, "firstCustomerMessageAt" | "sourceId">
  /**
   * The page and parameter set of THIS message in full, not only what changed
   * since the stored page. Needed only when `isOriginCandidate` says the
   * message may be the earliest; resolve it before the transaction.
   */
  webTouches?: WebTouchReference[]
}

/**
 * How the origin changes for a contact message: `merge` adds this message's
 * touches (the first message, or one at the same time as the earliest),
 * `replace` swaps the origin for them (a message strictly earlier than the
 * earliest known one).
 */
type OriginWrite = "merge" | "replace"

/**
 * Whether a contact message at `at` may be the earliest of the contact's direct
 * conversation, from the caller's snapshot alone. Only the contact's DM
 * (`sourceId` null) has an origin: a comment or an email thread has its own
 * `firstCustomerMessageAt` and never touches it.
 */
export const isOriginCandidate = (
  conversation: InboundOriginInput["conversation"],
  at: Date,
): boolean =>
  conversation.sourceId === null &&
  (conversation.firstCustomerMessageAt === null ||
    at <= conversation.firstCustomerMessageAt)

const toOriginEntries = (input: {
  adActivity: readonly ContactActivityEntry[]
  at: Date
  webTouches: readonly WebTouchReference[]
}): Omit<ContactActivityEntry, "activityType" | "contactId">[] => [
  ...input.adActivity.map(
    ({ parentReferenceId, referenceId, referenceType }) => ({
      occurredAt: input.at,
      parentReferenceId,
      referenceId,
      referenceType,
    }),
  ),
  ...input.webTouches.map(({ referenceId, referenceType }) => ({
    occurredAt: input.at,
    referenceId,
    referenceType,
  })),
]

/**
 * The origin of a contact: what its earliest direct-conversation message came
 * through (`originatedFrom` activity). The one activity type that is replaced,
 * not only appended, because an older message can turn up after a newer one.
 */
class ContactOriginService {
  /**
   * Decides, inside the transaction that records the message and BEFORE the
   * statement that writes `firstCustomerMessageAt`, whether this message
   * changes the origin. Reads the stored value under the conversation row lock
   * only when the caller's snapshot says the message may be the earliest, so a
   * later message (almost all of them) costs nothing. `null`: leave the origin
   * alone.
   *
   * The lock is taken before `updateFlowStepState`, whose response-SLA tracking
   * runs its policy and cache lookups before its own lock of the same row so a
   * cold cache never makes a lock-holding transaction wait on the pool. It is
   * the same row in the same mode, and the transaction would hold it from that
   * UPDATE on anyway, so nothing new can deadlock; the only cost is that those
   * lookups now run under the lock, and only for a message that may be the
   * contact's first (a later one never gets here).
   */
  async decide(input: {
    at: Date
    conversation: InboundOriginInput["conversation"]
    conversationId: string
    tx: DatabaseClient
    workspaceId: string
  }): Promise<OriginWrite | null> {
    const { at, conversation, conversationId, tx, workspaceId } = input
    if (
      !(
        contactActivityEnv().CONTACT_ACTIVITY_WRITES_ENABLED &&
        isOriginCandidate(conversation, at)
      )
    ) {
      return null
    }

    const stored = await lockFirstCustomerMessage(
      { conversationId, workspaceId },
      tx,
    )
    if (!stored) {
      return null
    }
    const earliest = stored.firstCustomerMessageAt
    if (earliest === null) {
      // No contact message before this one: nothing to replace.
      return "merge"
    }
    if (at < earliest) {
      return "replace"
    }
    return at.getTime() === earliest.getTime() ? "merge" : null
  }

  /**
   * Writes the decided change in a savepoint: the origin is secondary to the
   * message that carries it, so a failure is logged and the message is kept.
   */
  async apply(input: {
    adActivity: readonly ContactActivityEntry[]
    at: Date
    contactId: string
    tx: DatabaseClient
    webTouches: readonly WebTouchReference[]
    mode: OriginWrite
    workspaceId: string
  }): Promise<void> {
    const { contactId, tx, workspaceId } = input
    const entries = toOriginEntries(input)
    if (input.mode === "merge" && entries.length === 0) {
      return
    }

    try {
      await tx.transaction((savepoint) =>
        input.mode === "replace"
          ? contactActivityService.replaceActivityTypeForContact({
              activityType: "originatedFrom",
              contactId,
              entries,
              tx: savepoint,
              workspaceId,
            })
          : contactActivityService.record({
              entries: entries.map((entry) => ({
                ...entry,
                activityType: "originatedFrom",
                contactId,
              })),
              tx: savepoint,
              workspaceId,
            }),
      )
    } catch (err) {
      logger.error(
        { err, contactId, workspaceId },
        "contact-activity: could not record the contact origin",
      )
    }
  }
}

export const contactOriginService = new ContactOriginService()
