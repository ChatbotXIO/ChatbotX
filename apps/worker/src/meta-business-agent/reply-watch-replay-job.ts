import {
  canReplayAfterAutoTake,
  contactInboxService,
  threadControlService,
} from "@chatbotx.io/business"
import {
  type MetaReplyWatchReplayJobData,
  readMetaReplyWatchPreviousReplyAt,
} from "@chatbotx.io/worker-config"
import { enqueueOwnerReplay } from "../integration/handlers/ai-handover-take-back"
import { logger } from "../lib/logger"

type ReplayAttempt = { isFinalAttempt: boolean }

/**
 * `metaReplyWatchReplay` job: a later message of a burst a reply watch covers.
 * The first message rides in the watch job; this hands every other one back to
 * the bot once the watch took the thread, so none is left unanswered.
 *
 * - the watch of the message's burst is still `pending`: the take has not
 *   happened, so the job fails and BullMQ retries with backoff (on the last
 *   attempt it drops the message with a warning);
 * - the thread carries OUR `testOnlyNoReply` take and the watch ended `autoTaken`
 *   for this burst: replay (the `ai-takeback-replay-<messageId>` id and the
 *   standby-promotion claim keep it to once);
 * - a message older than the watch's start is replayed too when it came after
 *   the reply the watch armed over (`isInWatchedBurst`);
 * - anything else (a person took the thread, a qualifying reply cleared the
 *   watch, the take was refused and the thread flagged, a newer burst): drop.
 *   This job never takes a thread.
 */
/**
 * Whether the watch on the row covers the message. One that is not older than
 * the watch's start does. An OLDER one (delivered after the message that armed
 * the watch) is part of the burst when it is after the reply watermark the watch
 * armed over (`previousReplyAt`, kept in its own Redis key: one read), and
 * is dropped when that is unknown (the key expired or the job was re-queued by the
 * sweep) or when it was answered. If the watch job already replayed the
 * arming message, this earlier one is replayed after it: still answered, only
 * out of order.
 */
const isInWatchedBurst = async (
  row: { id: string; aiReplyWatchGeneration: number | null },
  since: Date,
  messageAt: Date,
): Promise<boolean> => {
  if (messageAt.getTime() >= since.getTime()) {
    return true
  }
  if (row.aiReplyWatchGeneration === null) {
    return false
  }
  const previousReplyAt = await readMetaReplyWatchPreviousReplyAt(
    row.id,
    row.aiReplyWatchGeneration,
  )
  if (previousReplyAt === undefined) {
    return false
  }
  return (
    previousReplyAt === null ||
    messageAt.getTime() > new Date(previousReplyAt).getTime()
  )
}

export async function runMetaReplyWatchReplay(
  data: MetaReplyWatchReplayJobData,
  attempt: ReplayAttempt,
): Promise<void> {
  const row = await contactInboxService.findByUncached({
    where: { id: data.contactInboxId, inboxId: data.inboxId },
  })
  const since = row?.aiReplyWatchSince ? new Date(row.aiReplyWatchSince) : null
  const messageAt = new Date(data.messageAt)
  if (
    !row ||
    since === null ||
    !(await isInWatchedBurst(row, since, messageAt))
  ) {
    logger.info(
      { contactInboxId: data.contactInboxId, messageId: data.replay.messageId },
      "Reply watch replay dropped: no watch covers this message",
    )
    return
  }
  if (row.aiReplyWatchOutcome === "pending") {
    if (attempt.isFinalAttempt) {
      logger.warn(
        {
          contactInboxId: data.contactInboxId,
          messageId: data.replay.messageId,
        },
        "Reply watch replay dropped: the watch never settled",
      )
      return
    }
    throw new Error("The reply watch has not taken the thread yet; retrying")
  }
  const current = await threadControlService.resolveCurrentState({
    workspaceId: data.workspaceId,
    contactInboxId: data.contactInboxId,
  })
  const isOurWatchTake =
    row.aiReplyWatchOutcome === "autoTaken" &&
    canReplayAfterAutoTake(current) &&
    current?.recovery?.recoveryReason === "testOnlyNoReply"
  if (!isOurWatchTake) {
    logger.info(
      { contactInboxId: data.contactInboxId, messageId: data.replay.messageId },
      "Reply watch replay dropped: the thread is not ours through the watch's take",
    )
    return
  }
  await enqueueOwnerReplay(data.replay)
}
