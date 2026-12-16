import type { SocialTargetOutcome } from "@chatbotx.io/database/repositories"
import { RealtimeEventType } from "@chatbotx.io/realtime-protocol"
import type { SocialPostTargetStatus } from "@chatbotx.io/utils/social-post"
import {
  getPostApprovalNotificationJobId,
  getPostNotificationJobId,
  NotificationJobAction,
  type NotificationJobPost,
  notificationQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../logger"
import { queueWorkspaceRealtimeEvent } from "../platform/realtime-broadcast"

/** What a change tells the Posts pages: which post, which destination (if one), and the status it now has. */
export type SocialPostChange = {
  socialPostId: string
  status: string
  targetId?: string
  workspaceId: string
}

/** The target status a stored outcome leaves behind. */
const TARGET_STATUS_OF_OUTCOME: Record<
  SocialTargetOutcome["kind"],
  SocialPostTargetStatus
> = {
  failed: "failed",
  headPublished: "processing",
  needsReview: "needsReview",
  processing: "processing",
  published: "published",
  retry: "pending",
  returnedToDraft: "pending",
}

/** The outcomes a person is pushed about, and the job that does it. */
const PUSH_ACTION_OF_OUTCOME: Partial<
  Record<SocialTargetOutcome["kind"], NotificationJobPost["type"]>
> = {
  failed: NotificationJobAction.notifyPostFailed,
  needsReview: NotificationJobAction.notifyPostNeedsReview,
  returnedToDraft: NotificationJobAction.notifyPostReturnedToDraft,
}

/**
 * Tells every open Posts page that a post changed. Call after the write has
 * committed. Best effort: a Redis failure is logged and never reaches the write.
 */
export const emitSocialPostChanged = async (
  change: SocialPostChange,
): Promise<void> => {
  try {
    await queueWorkspaceRealtimeEvent(change.workspaceId, {
      data: {
        socialPostId: change.socialPostId,
        status: change.status,
        ...(change.targetId ? { targetId: change.targetId } : {}),
      },
      eventType: RealtimeEventType.socialPostChanged,
    })
  } catch (err) {
    logger.warn(
      { err, socialPostId: change.socialPostId },
      "social-post: realtime event failed",
    )
  }
}

type SettledTarget = {
  attemptCount: number
  /** The lease of the claim that stored the result. */
  claimFence?: Date
  id: string
  socialPostId: string
  workspaceId: string
}

/**
 * What makes a push unique for its target: the attempt, so storing the same
 * result again pushes once. A send-back to draft returns its attempt (the
 * number repeats on the next one), so each is told apart by its claim.
 */
const pushOccurrenceOf = (
  target: SettledTarget,
  outcome: SocialTargetOutcome,
): number =>
  outcome.kind === "returnedToDraft" && target.claimFence
    ? target.claimFence.getTime()
    : target.attemptCount

/**
 * After a target's result was stored: the realtime event for every outcome, and
 * a push for `failed` / `needsReview` / `returnedToDraft` (job id per target and attempt, so a
 * recovery that stores the same result again pushes once). Best effort.
 */
export const announceSettledTarget = async (
  target: SettledTarget,
  outcome: SocialTargetOutcome,
): Promise<void> => {
  await emitSocialPostChanged({
    socialPostId: target.socialPostId,
    status: TARGET_STATUS_OF_OUTCOME[outcome.kind],
    targetId: target.id,
    workspaceId: target.workspaceId,
  })
  const action = PUSH_ACTION_OF_OUTCOME[outcome.kind]
  if (!action) {
    return
  }
  try {
    await notificationQueue.add(
      action,
      {
        data: {
          attempt: target.attemptCount,
          socialPostId: target.socialPostId,
          targetId: target.id,
          workspaceId: target.workspaceId,
        },
        type: action,
      },
      {
        jobId: getPostNotificationJobId(
          action,
          target.id,
          pushOccurrenceOf(target, outcome),
        ),
      },
    )
  } catch (err) {
    logger.warn(
      { err, targetId: target.id },
      "social-post: failed to enqueue the push notification",
    )
  }
}

/** How long before its slot a post still waiting for approval reminds the members. */
export const APPROVAL_REMINDER_LEAD_MS = 2 * 60 * 60 * 1000

/**
 * After an AI series run's post was written and waits for a person: one push
 * now, and one reminder `APPROVAL_REMINDER_LEAD_MS` before the slot (none when
 * the slot is nearer than that: the first push is the reminder). Job ids are
 * fixed per post and kind, so a rerun of the preparation pushes nothing twice.
 * The jobs check the post is still `pending` when they run. Best effort.
 */
export const announcePostAwaitingApproval = async (input: {
  now?: Date
  slotAt: Date
  socialPostId: string
  workspaceId: string
}): Promise<void> => {
  const { socialPostId, workspaceId } = input
  const data = { socialPostId, workspaceId }
  const reminderDelay =
    input.slotAt.getTime() -
    APPROVAL_REMINDER_LEAD_MS -
    (input.now ?? new Date()).getTime()
  try {
    await notificationQueue.add(
      NotificationJobAction.notifyPostAwaitingApproval,
      { data, type: NotificationJobAction.notifyPostAwaitingApproval },
      {
        jobId: getPostApprovalNotificationJobId(
          NotificationJobAction.notifyPostAwaitingApproval,
          socialPostId,
        ),
      },
    )
    if (reminderDelay > 0) {
      await notificationQueue.add(
        NotificationJobAction.notifyPostApprovalReminder,
        { data, type: NotificationJobAction.notifyPostApprovalReminder },
        {
          delay: reminderDelay,
          jobId: getPostApprovalNotificationJobId(
            NotificationJobAction.notifyPostApprovalReminder,
            socialPostId,
          ),
        },
      )
    }
  } catch (err) {
    logger.warn(
      { err, socialPostId },
      "social-post: failed to enqueue the approval push notification",
    )
  }
}

/**
 * A member moved the slot of a post waiting for approval: its reminder moves
 * too. The delayed job with the fixed id is removed, the slot is read again
 * right before the new job is queued (so the last write wins, and a post that
 * was decided meanwhile gets none), and the new job is for that slot minus the
 * lead, or none when that is nearer than the lead. A job that cannot be
 * removed (it is running) is logged and the new one is still tried. Call it
 * after the write committed. Best effort.
 */
export const replaceApprovalReminder = async (input: {
  currentSlot: () => Promise<Date | null>
  now?: Date
  socialPostId: string
  workspaceId: string
}): Promise<void> => {
  const { socialPostId, workspaceId } = input
  const jobId = getPostApprovalNotificationJobId(
    NotificationJobAction.notifyPostApprovalReminder,
    socialPostId,
  )
  try {
    try {
      await (await notificationQueue.getJob(jobId))?.remove()
    } catch (err) {
      logger.warn(
        { err, socialPostId },
        "social-post: the old approval reminder could not be removed",
      )
    }
    const slotAt = await input.currentSlot()
    if (!slotAt) {
      return
    }
    const delay =
      slotAt.getTime() -
      APPROVAL_REMINDER_LEAD_MS -
      (input.now ?? new Date()).getTime()
    if (delay > 0) {
      await notificationQueue.add(
        NotificationJobAction.notifyPostApprovalReminder,
        {
          data: { socialPostId, workspaceId },
          type: NotificationJobAction.notifyPostApprovalReminder,
        },
        { delay, jobId },
      )
    }
  } catch (err) {
    logger.warn(
      { err, socialPostId },
      "social-post: failed to move the approval reminder",
    )
  }
}
