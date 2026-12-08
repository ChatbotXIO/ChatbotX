import {
  canReplayAfterAutoTake,
  clearWatchForGeneration,
  contactInboxService,
  conversationService,
  flagThreadForPerson,
  isWatchStillPending,
  type ReplyWatchJobOutcome,
  runReplyWatchJob,
  settleWatchAutoTaken,
  settleWatchFlagged,
  threadControlService,
} from "@chatbotx.io/business"
import { requestThreadControlAction } from "@chatbotx.io/channel-registry/thread-control"
import { ThreadControlTakeRefusedError } from "@chatbotx.io/sdk"
import type { MetaReplyWatchJobData } from "@chatbotx.io/worker-config"
import {
  enqueueOwnerReplay,
  isPermanentThreadControlFailure,
} from "../integration/handlers/ai-handover-take-back"
import { logger } from "../lib/logger"
import { recoverFromSignal } from "./recovery"
import { metaBusinessAgentWorkerRequest, routingRefreshPorts } from "./routing"

type ReplyWatchScope = {
  workspaceId: string
  contactInboxId: string
  generation: number
}

type WatchAttempt = {
  /** BullMQ `attemptsMade + 1 >= attempts`: a failure now would end the job with the watch still pending. */
  isFinalAttempt: boolean
}

/**
 * The take of a watch whose 5 minutes passed with no reply. True only when the
 * thread is now ours through THIS take; false once the watch was settled or
 * cleared here (the caller does nothing more). A Meta refusal (2494191) records the
 * recovery signal and flags the thread; a failure a retry can fix rethrows, until
 * the last attempt, which flags instead (a failed job is kept, so nothing would
 * ever queue the watch again).
 */
const takeForWatch = async (
  data: MetaReplyWatchJobData,
  scope: ReplyWatchScope,
  outcome: ReplyWatchJobOutcome,
  attempt: WatchAttempt,
): Promise<boolean> => {
  const conversation = await conversationService.findOrCreate({
    workspaceId: data.workspaceId,
    contactId: data.contactId,
    sourceId: null,
  })
  // The last await before the take: a qualifying reply may have cleared the
  // watch while the job read Meta's state and the conversation; it does not change the thread version, so the take would not notice.
  if (!(await isWatchStillPending(scope))) {
    logger.info(
      { contactInboxId: data.contactInboxId },
      "Reply watch cleared or settled before its take; nothing is taken",
    )
    return false
  }
  try {
    const snapshot = await requestThreadControlAction({
      workspaceId: data.workspaceId,
      contactInboxId: data.contactInboxId,
      conversationId: conversation.id,
      action: "take",
      expectedThreadControlUpdatedAt: outcome.threadControlUpdatedAt,
      recoveryReason: "testOnlyNoReply",
    })
    if (
      snapshot.threadControlState === "owned" &&
      snapshot.threadControlLastEvent === "taken"
    ) {
      return true
    }
    // A newer event won (the version changed before the take): nothing was
    // taken, so the watch no longer applies.
    await clearWatchForGeneration(scope)
    return false
  } catch (err) {
    return await settleFailedTake(data, scope, conversation.id, err, attempt)
  }
}

/** Always false: the take did not happen, and the watch is settled or the job retries. */
const settleFailedTake = async (
  data: MetaReplyWatchJobData,
  scope: ReplyWatchScope,
  conversationId: string,
  err: unknown,
  attempt: WatchAttempt,
): Promise<false> => {
  if (!(isPermanentThreadControlFailure(err) || attempt.isFinalAttempt)) {
    throw err
  }
  // 2494191 (no take role) suspends automatic takes and queues a roles refresh;
  // any other failure just flags the thread.
  if (err instanceof ThreadControlTakeRefusedError) {
    await recoverFromSignal("takeRefusedNoRole", {
      workspaceId: data.workspaceId,
      inboxId: data.inboxId,
      contactInboxId: data.contactInboxId,
      conversationId,
    })
  }
  logger.warn(
    { err, contactInboxId: data.contactInboxId },
    "Reply watch take failed; flagging the thread for a person",
  )
  await settleWatchFlagged(scope)
  return false
}

/**
 * The replay itself failed to queue after the watch was settled `autoTaken`:
 * the job would find the watch settled on a retry and never replay, so the
 * thread is flagged for a person instead (a replay queued twice is harmless;
 * a customer left unanswered is not).
 */
const flagUnreplayed = async (
  data: MetaReplyWatchJobData,
  replay: NonNullable<MetaReplyWatchJobData["replay"]>,
  err: unknown,
): Promise<void> => {
  logger.error(
    { err, contactInboxId: data.contactInboxId },
    "Reply watch replay could not be queued; flagging the thread for a person",
  )
  const contactInbox = await contactInboxService.findByUncached({
    where: { id: data.contactInboxId, inboxId: data.inboxId },
  })
  if (contactInbox) {
    await flagThreadForPerson({
      workspaceId: data.workspaceId,
      contactInboxId: data.contactInboxId,
      contactInbox,
      messageId: replay.messageId,
      messageAt: new Date(),
    })
  }
}

/**
 * The thread is ours through this watch's take: settles the watch BEFORE the
 * replay and replays only when the settle won (a qualifying reply that landed
 * meanwhile cleared the watch and the customer was already answered). A job with
 * no replay payload (the recovery sweep queued it again) took the thread and
 * has nothing to replay: it ends `flagged`, "Taken over - please reply".
 */
const finishAfterTake = async (
  data: MetaReplyWatchJobData,
  scope: ReplyWatchScope,
): Promise<void> => {
  const { replay } = data
  if (!replay) {
    await settleWatchFlagged(scope)
    return
  }
  if (!(await settleWatchAutoTaken(scope))) {
    logger.info(
      { contactInboxId: data.contactInboxId },
      "Reply watch: the watch was settled or cleared meanwhile; nothing is replayed",
    )
    return
  }
  await queueReplayOrFlag(data, replay)
}

const queueReplayOrFlag = async (
  data: MetaReplyWatchJobData,
  replay: NonNullable<MetaReplyWatchJobData["replay"]>,
): Promise<void> => {
  try {
    await enqueueOwnerReplay(replay)
  } catch (err) {
    await flagUnreplayed(data, replay, err)
  }
}

/**
 * A retry of a watch already settled `autoTaken`: only the (idempotent) replay is
 * left, and only while the thread is still ours through this watch's take (the
 * same guard as the follow-up replay job). A person who took it meanwhile, or any
 * newer owner, drops it.
 */
const replaySettledWatch = async (data: MetaReplyWatchJobData) => {
  if (!data.replay) {
    return
  }
  const current = await threadControlService.resolveCurrentState({
    workspaceId: data.workspaceId,
    contactInboxId: data.contactInboxId,
  })
  if (
    !(
      canReplayAfterAutoTake(current) &&
      current?.recovery?.recoveryReason === "testOnlyNoReply"
    )
  ) {
    logger.info(
      { contactInboxId: data.contactInboxId },
      "Reply watch replay dropped: the thread is not ours through the watch's take",
    )
    return
  }
  await queueReplayOrFlag(data, data.replay)
}

/**
 * `metaReplyWatch` job: 5 minutes after a customer outside the test list wrote
 * and nobody answered. `runReplyWatchJob` decides (stale, cleared, take, resume,
 * flagged); this does what a `take` or `resume` leaves: take the thread with the
 * `testOnlyNoReply` reason (resume: a previous attempt already took it), settle
 * the watch, then replay the first unanswered message once.
 */
export async function runMetaReplyWatch(
  data: MetaReplyWatchJobData,
  attempt: WatchAttempt,
): Promise<void> {
  const scope: ReplyWatchScope = {
    workspaceId: data.workspaceId,
    contactInboxId: data.contactInboxId,
    generation: data.generation,
  }
  const outcome = await runReplyWatchJob(
    metaBusinessAgentWorkerRequest(data),
    routingRefreshPorts,
    {
      contactInboxId: data.contactInboxId,
      generation: data.generation,
      isFinalAttempt: attempt.isFinalAttempt,
    },
  )
  if (outcome.action === "stale" || outcome.action === "cleared") {
    logger.info(
      { contactInboxId: data.contactInboxId, reason: outcome.reason },
      "Reply watch ended without a take",
    )
    return
  }
  if (outcome.action === "flagged") {
    logger.info(
      { contactInboxId: data.contactInboxId, reason: outcome.reason },
      "Reply watch flagged: ChatbotX cannot take this chat back",
    )
    return
  }
  if (outcome.action === "replay") {
    await replaySettledWatch(data)
    return
  }
  const isTaken =
    outcome.action === "resume" ||
    (await takeForWatch(data, scope, outcome, attempt))
  if (isTaken) {
    await finishAfterTake(data, scope)
  }
}
