import {
  socialPostApprovalService,
  workspaceService,
} from "@chatbotx.io/business"
import {
  NotificationJobAction,
  type NotificationJobPostApproval,
} from "@chatbotx.io/worker-config"
import { deliverPushToUsers } from "../lib/deliver-push"
import { getExpoClient } from "../lib/expo"
import {
  resolvePostRecipientUserIds,
  truncatePostPushBody,
} from "../lib/post-push"
import { t } from "../lib/strings"

/**
 * Pushes "A post needs your review" for an AI series post that waits for
 * approval: once when it was written, once more two hours before its slot (the
 * reminder is prefixed with the slot's time). Nothing is sent when the post
 * was approved, rejected, expired or deleted before the job ran. The job id is
 * fixed per post and kind, so each goes out once.
 */
export const notifyPostApproval = async (
  job: NotificationJobPostApproval,
): Promise<void> => {
  const expo = getExpoClient()
  if (!expo) {
    return
  }
  const { socialPostId, workspaceId } = job.data
  const awaiting = await socialPostApprovalService.findAwaiting({
    socialPostId,
    workspaceId,
  })
  if (!awaiting) {
    return
  }
  await deliverPushToUsers({
    expo,
    userIds: await resolvePostRecipientUserIds(workspaceId, "postNeedsReview"),
    content: async () => {
      const workspace = await workspaceService.find({
        where: { id: workspaceId },
      })
      const time =
        job.type === NotificationJobAction.notifyPostApprovalReminder
          ? new Intl.DateTimeFormat(workspace?.language ?? "en", {
              dateStyle: "short",
              timeStyle: "short",
              timeZone: workspace?.timezone ?? "UTC",
            }).format(awaiting.slotAt)
          : null
      return {
        title: t(workspace?.language).postNeedsReview,
        body: truncatePostPushBody(
          [time, awaiting.text].filter(Boolean).join(" · "),
        ),
        data: { workspaceId, socialPostId },
      }
    },
  })
}
