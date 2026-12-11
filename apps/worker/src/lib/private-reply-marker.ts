import {
  contactActivityService,
  conversationService,
} from "@chatbotx.io/business"
import { DeliveryAcceptance, deliveryAcceptanceOf } from "@chatbotx.io/sdk"
import { logger } from "./logger"

/**
 * Wraps the last shared dispatch boundary of a private reply (after the
 * worker-side preparation, before the channel handler or API call) with the
 * `Conversation.privateReplyAt` marker:
 *
 * 1. `tryMarkPrivateReply` runs BEFORE the provider call, because bookkeeping
 *    after the provider accepted the DM cannot be retried without sending it a
 *    second time. A failed write aborts the send (it throws).
 * 2. An already marked row does not block the send: that attempt simply does not
 *    own the marker.
 * 3. The owner undoes its marker (`WHERE privateReplyAt = :attemptAt`) only when
 *    the thrown error is a typed delivery error proving `acceptance = 'none'`,
 *    or the send succeeded with `sentCount = 0`. Timeouts, dropped connections,
 *    5xx, unclassified answers and failures after an accepted part leave it.
 * 4. A non-owning attempt that was accepted, or that failed with anything but a
 *    proven `acceptance = 'none'` (`partial`, `unknown`, untyped), re-asserts the
 *    marker, best effort: the owner may have cleared it on its own proven
 *    rejection, and this attempt is not proven undelivered.
 *
 * 5. An accepted send (owner or not), or one that failed with a typed
 *    `acceptance = 'partial'` (a part already reached the contact), records the
 *    contact's private-reply source for the post (`source`), best effort. A
 *    retry cannot repair it: a second anchored send is rejected. `none` and
 *    `unknown` record nothing.
 *
 * No `sourceCommentConversationId` (a job enqueued before the field existed, or
 * a send that is not a private reply) runs `send` untouched.
 */
export async function dispatchWithPrivateReplyMarker<T>(props: {
  workspaceId: string
  sourceCommentConversationId: string | undefined
  /**
   * Who received the DM and which internal `ChannelPost.id` it answers. The
   * post id is absent on a job queued before it was propagated: no source is
   * recorded then.
   */
  source?: { contactId: string; channelPostId: string | undefined }
  send: () => Promise<T>
}): Promise<T> {
  const { workspaceId, sourceCommentConversationId: conversationId } = props
  if (!conversationId) {
    return await props.send()
  }

  const attemptAt = new Date()
  let ownsMarker: boolean
  try {
    ownsMarker = await conversationService.tryMarkPrivateReply({
      workspaceId,
      conversationId,
      attemptAt,
    })
  } catch (err) {
    // The driver's message embeds the SQL and its parameters; callers surface
    // an error's message to the workspace (Error Log, analytics), so throw a
    // fixed one and keep the original on `cause` and in the app log.
    logger.error(
      { err, workspaceId, conversationId },
      "Could not take the private reply marker; the private reply is not sent",
    )
    throw new Error(
      "The private reply was not sent: its delivery marker could not be recorded",
      { cause: err },
    )
  }

  const clearOwnAttempt = () =>
    bestEffort("clear", { workspaceId, conversationId }, () =>
      conversationService.clearPrivateReplyAttempt({
        workspaceId,
        conversationId,
        attemptAt,
      }),
    )

  const reassert = () =>
    bestEffort("reassert", { workspaceId, conversationId }, () =>
      // The same compare-and-set as the first take: fills a marker another
      // attempt's clear left empty, keeps an existing one. Ownership is moot.
      conversationService
        .tryMarkPrivateReply({ workspaceId, conversationId, attemptAt })
        .then(() => undefined),
    )

  const recordSource = async () => {
    if (props.source) {
      await contactActivityService.recordPrivateReplySource({
        workspaceId,
        contactId: props.source.contactId,
        channelPostId: props.source.channelPostId,
        occurredAt: attemptAt,
      })
    }
  }

  let result: T
  try {
    result = await props.send()
  } catch (error) {
    const acceptance = deliveryAcceptanceOf(error)
    if (acceptance === DeliveryAcceptance.none) {
      if (ownsMarker) {
        await clearOwnAttempt()
      }
    } else if (!ownsMarker) {
      await reassert()
    }
    if (acceptance === DeliveryAcceptance.partial) {
      await recordSource()
    }
    throw error
  }

  if (!ownsMarker) {
    // Only an accepted send re-asserts: a handler that sent nothing proves no DM.
    if (!isEmptySend(result)) {
      await reassert()
    }
  } else if (isEmptySend(result)) {
    await clearOwnAttempt()
  }

  if (!isEmptySend(result)) {
    await recordSource()
  }
  return result
}

/** A handler that returned `sentCount: 0` sent nothing, so the marker is moot. */
function isEmptySend(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    "sentCount" in result &&
    result.sentCount === 0
  )
}

async function bestEffort(
  step: "clear" | "reassert",
  context: { workspaceId: string; conversationId: string },
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run()
  } catch (err) {
    logger.warn(
      { err, step, ...context },
      "Private reply marker update failed after the dispatch",
    )
  }
}
