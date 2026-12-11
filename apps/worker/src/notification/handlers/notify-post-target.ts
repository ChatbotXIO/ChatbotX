import { socialPostService, workspaceService } from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type {
  SocialPostTargetStatus,
  WorkspaceMemberNotificationTypes,
} from "@chatbotx.io/database/partials"
import { isSentBackToDraft } from "@chatbotx.io/utils/social-post"
import {
  NotificationJobAction,
  type NotificationJobPost,
} from "@chatbotx.io/worker-config"
import { deliverPushToUsers } from "../lib/deliver-push"
import { getExpoClient } from "../lib/expo"
import {
  resolvePostRecipientUserIds,
  truncatePostPushBody,
} from "../lib/post-push"
import { t } from "../lib/strings"

/** The title strings a post push can carry. */
type PostPushTitle = "postFailed" | "postNeedsReview" | "postReturnedToDraft"

/** What a push reads of the target, to check it still applies. */
type PushedTarget = {
  errorCode: string | null
  scheduledAt: Date | null
  status: SocialPostTargetStatus
}

/**
 * The member setting, title and current state each post push is about. A push
 * whose target moved on before the job ran (retried, resolved, rescheduled) is
 * not sent.
 */
const POST_PUSH = {
  [NotificationJobAction.notifyPostFailed]: {
    isCurrent: (target: PushedTarget) => target.status === "failed",
    setting: "postFailed",
    title: "postFailed",
  },
  [NotificationJobAction.notifyPostNeedsReview]: {
    isCurrent: (target: PushedTarget) => target.status === "needsReview",
    setting: "postNeedsReview",
    title: "postNeedsReview",
  },
  // Not published for lack of messages: still a draft saying so.
  [NotificationJobAction.notifyPostReturnedToDraft]: {
    isCurrent: isSentBackToDraft,
    setting: "postFailed",
    title: "postReturnedToDraft",
  },
} as const satisfies Record<
  NotificationJobPost["type"],
  {
    isCurrent: (target: PushedTarget) => boolean
    setting: keyof WorkspaceMemberNotificationTypes
    title: PostPushTitle
  }
>

/** A post deleted before its push went out has nothing to announce. */
const findPost = async (input: { id: string; workspaceId: string }) => {
  try {
    return await socialPostService.get(input)
  } catch (error) {
    if (error instanceof ChatbotXException && error.code === "notFound") {
      return null
    }
    throw error
  }
}

/**
 * Pushes "Post failed to publish" / "A post needs your review" / "Post not
 * published: not enough messages" to the members
 * who want it. Skipped when the target has moved on (retried or resolved)
 * before the job ran. The job id is per target and attempt.
 */
export const notifyPostTarget = async (
  job: NotificationJobPost,
): Promise<void> => {
  const expo = getExpoClient()
  if (!expo) {
    return
  }
  const { workspaceId, socialPostId, targetId } = job.data
  const push = POST_PUSH[job.type]
  const post = await findPost({ id: socialPostId, workspaceId })
  const target = post?.targets.find((candidate) => candidate.id === targetId)
  if (!(target && push.isCurrent(target))) {
    return
  }

  await deliverPushToUsers({
    expo,
    userIds: await resolvePostRecipientUserIds(workspaceId, push.setting),
    content: async () => {
      const workspace = await workspaceService.find({
        where: { id: workspaceId },
      })
      const strings = t(workspace?.language)
      return {
        title: strings[push.title],
        body: truncatePostPushBody(
          [target.destination.name, target.errorMessage]
            .filter(Boolean)
            .join(" · "),
        ),
        data: { workspaceId, socialPostId, targetId },
      }
    },
  })
}
