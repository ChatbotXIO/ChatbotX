import {
  armReplyWatchForStandbyMessage,
  clearWatchOnReply,
  contactInboxService,
  metaBusinessAgentService,
  type ReplyEvidence,
  type ReplyWatchArmingVerdict,
} from "@chatbotx.io/business"
import { replyEvidenceAttributesSchema } from "@chatbotx.io/business/meta-business-agent/echo-attributes"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { parseMetaBusinessAgentChannel } from "@chatbotx.io/utils/channel"
import {
  enqueueMetaReplyWatch,
  enqueueMetaReplyWatchReplay,
  META_REPLY_WATCH_DELAY_MS,
  META_REPLY_WATCH_REPLAY_MARGIN_MS,
} from "@chatbotx.io/worker-config"
import { metaBusinessAgentWorkerRequest, routingRefreshPorts } from "./routing"

/** The stored standby copy: what the watch needs of it. */
type StandbyCopy = {
  id: string
  conversationId: string
  contactInboxId: string
  messageType: string
  createdAt: Date | string
  contentAttributes?: unknown
}

type StandbyReplyWatchProps = {
  workspaceId: string
  inboxId: string
  integrationType: string
  integrationIdentifier: string
  /** The customer's message as an owner delivery (replayed after a take); absent when it cannot be replayed. */
  ownerReplayPayload?: unknown
  /** The provider's time of the customer's message; absent when it sent none. */
  providerTimestamp?: Date
  standbyCopy: StandbyCopy
  /** The thread's watch outcome when the message arrived; an echo clears only a `pending` or `flagged` one. */
  aiReplyWatchOutcome: ContactInboxModel["aiReplyWatchOutcome"] | null
}

/**
 * A later message of a burst already covered by a watch (pending, or settled
 * inside its window), or one that lost the arming race to another message of
 * the burst: its replay follows the watch's take.
 */
const FOLLOW_UP_VERDICTS: ReadonlySet<ReplyWatchArmingVerdict> = new Set([
  "alreadyWatching",
  "sameBurst",
  "lostRace",
])

/**
 * `sameBurst` also covers a watch that ended `flagged`: nothing took that
 * thread, so there is no take to follow and a replay would be answered by no one.
 * Only a `pending` watch (`alreadyWatching`), an `autoTaken` one or a lost race has one.
 */
const isFollowUp = (
  verdict: ReplyWatchArmingVerdict,
  outcome: ContactInboxModel["aiReplyWatchOutcome"] | null,
): boolean =>
  FOLLOW_UP_VERDICTS.has(verdict) &&
  !(verdict === "sameBurst" && outcome === "flagged")

const isWatchOwnMessage = (
  contactInbox: Pick<ContactInboxModel, "aiReplyWatchMessageId">,
  messageId: string,
): boolean => String(contactInbox.aiReplyWatchMessageId) === messageId

/** What is left of the watch's 5 minutes; zero (run now) once past. */
const remainingWatchDelayMs = (since: Date | string | null): number =>
  since
    ? Math.max(
        0,
        new Date(since).getTime() + META_REPLY_WATCH_DELAY_MS - Date.now(),
      )
    : META_REPLY_WATCH_DELAY_MS

/**
 * Past the time left on the watch (a full delay when the start is unknown), plus
 * the message's own offset from the watch's start, so the follow-ups of a burst
 * keep their original spacing and run in the order the customer wrote them.
 */
const followUpDelayMs = (
  since: Date | string | null,
  messageAt: Date,
): number => {
  const spacing = since
    ? Math.max(0, messageAt.getTime() - new Date(since).getTime())
    : 0
  return (
    remainingWatchDelayMs(since) + spacing + META_REPLY_WATCH_REPLAY_MARGIN_MS
  )
}

/**
 * The reply evidence a standby echo carries (`echoKind` and `providerTimestamp`,
 * stored on the message by the channel). A missing or unusable value reads as no
 * timestamp, which never clears a watch.
 */
const readReplyEvidence = (
  contentAttributes: unknown,
): ReplyEvidence | null => {
  const parsed = replyEvidenceAttributesSchema.safeParse(contentAttributes)
  if (!parsed.success) {
    return null
  }
  const timestamp = parsed.data.providerTimestamp
    ? new Date(parsed.data.providerTimestamp)
    : null
  return {
    echoKind: parsed.data.echoKind,
    providerTimestamp:
      timestamp && !Number.isNaN(timestamp.getTime()) ? timestamp : null,
  }
}

/**
 * A customer's message on a thread another responder holds: starts the 5 minute
 * "no reply seen" watch when this number is in test-only mode and the customer
 * is outside the test list. Cost per message, in order, stopping at the first
 * that fails: the channel (free); the audience (the cached status the take-back
 * check just read, no query for a number that answers everyone); then ONE
 * primary-key read of the thread, and `armReplyWatchForStandbyMessage`, whose
 * own order is local rules, reply monitoring (stored data) and only then the
 * test list (one Meta read, once per burst). The job is queued only when the
 * watch was armed, so a duplicate, a lost race or a later message of the same
 * burst queues nothing.
 */
const armReplyWatch = async (props: StandbyReplyWatchProps): Promise<void> => {
  const { standbyCopy } = props
  if (!parseMetaBusinessAgentChannel(props.integrationType)) {
    return
  }
  const request = metaBusinessAgentWorkerRequest(props)
  const audience = await metaBusinessAgentService.readAudienceNow(request)
  if (audience !== "testNumbersOnly") {
    return
  }
  const contactInbox = await contactInboxService.findByUncached({
    where: { id: standbyCopy.contactInboxId, inboxId: props.inboxId },
  })
  if (!contactInbox) {
    return
  }
  const messageAt = props.providerTimestamp ?? new Date(standbyCopy.createdAt)
  const verdict = await armReplyWatchForStandbyMessage(request, {
    contactInbox,
    audience,
    messageId: standbyCopy.id,
    messageAt,
    ports: routingRefreshPorts,
  })
  const replay = props.ownerReplayPayload
    ? {
        integrationType: props.integrationType,
        integrationIdentifier: props.integrationIdentifier,
        messageId: standbyCopy.id,
        payload: props.ownerReplayPayload,
      }
    : undefined
  if (verdict.verdict === "arm" && verdict.generation !== null) {
    await enqueueMetaReplyWatch({
      workspaceId: props.workspaceId,
      inboxId: props.inboxId,
      contactInboxId: contactInbox.id,
      contactId: contactInbox.contactId,
      generation: verdict.generation,
      previousReplyAt: verdict.previousReplyAt?.toISOString() ?? null,
      ...(replay ? { replay } : {}),
    })
    return
  }
  // A retry of the message that armed this watch (its first enqueue failed, so
  // only the recovery sweep would re-create the job, and without the replay):
  // queue the watch's own job again, same id so it is a no-op when it exists.
  // The watermark it armed over is unknown here and left out: an earlier
  // out-of-order message is then dropped, as for any job the sweep re-queues.
  if (
    replay &&
    verdict.verdict === "alreadyWatching" &&
    isWatchOwnMessage(contactInbox, standbyCopy.id)
  ) {
    await enqueueMetaReplyWatch(
      {
        workspaceId: props.workspaceId,
        inboxId: props.inboxId,
        contactInboxId: contactInbox.id,
        contactId: contactInbox.contactId,
        generation: contactInbox.aiReplyWatchGeneration ?? 0,
        replay,
      },
      { delayMs: remainingWatchDelayMs(contactInbox.aiReplyWatchSince) },
    )
    return
  }
  if (replay && isFollowUp(verdict.verdict, contactInbox.aiReplyWatchOutcome)) {
    await enqueueMetaReplyWatchReplay(
      {
        workspaceId: props.workspaceId,
        inboxId: props.inboxId,
        contactInboxId: contactInbox.id,
        messageAt: messageAt.toISOString(),
        replay,
      },
      { delayMs: followUpDelayMs(contactInbox.aiReplyWatchSince, messageAt) },
    )
  }
}

/**
 * Another responder's Service message reached the standby feed: a reply that
 * answers a pending or flagged watch (see `clearWatchOnReply`: a template, an
 * echo with no timestamp, a duplicate or an older one never does). With no watch
 * on a test-only number it only remembers the reply's time, so the customer
 * message it answered cannot arm a watch when it is delivered again or late. A
 * settled (`autoTaken`) watch and any other audience cost no write.
 */
const clearReplyWatch = async (
  props: StandbyReplyWatchProps,
): Promise<void> => {
  const { aiReplyWatchOutcome: outcome } = props
  if (outcome === "autoTaken") {
    return
  }
  const reply = readReplyEvidence(props.standbyCopy.contentAttributes)
  if (!reply) {
    return
  }
  if (
    outcome === null &&
    (await metaBusinessAgentService.readAudienceNow(
      metaBusinessAgentWorkerRequest(props),
    )) !== "testNumbersOnly"
  ) {
    return
  }
  // One atomic write, whatever the outcome is by now: a watch armed since the
  // row was read is cleared too.
  await clearWatchOnReply({
    workspaceId: props.workspaceId,
    contactInboxId: props.standbyCopy.contactInboxId,
    reply,
  })
}

/** What a stored standby copy means to the reply watch, by its direction. */
const STANDBY_WATCH_STEPS: Record<
  string,
  (props: StandbyReplyWatchProps) => Promise<void>
> = {
  incoming: armReplyWatch,
  outgoing: clearReplyWatch,
}

/**
 * Called once per stored standby copy: a customer message may start a watch, an
 * echo of another responder's reply may end one. A failure rethrows, so the
 * standby job retries (the copy is already stored; both steps are idempotent).
 */
export async function trackStandbyForReplyWatch(
  props: StandbyReplyWatchProps,
): Promise<void> {
  await STANDBY_WATCH_STEPS[props.standbyCopy.messageType]?.(props)
}
