import { flowService, tiktokIntegrationService } from "@chatbotx.io/business"
import type { MessageWithAttachments } from "@chatbotx.io/database/repositories"
import type { ConversationModel } from "@chatbotx.io/database/types"
import { distributedStore } from "@chatbotx.io/redis"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import { integrationQueue } from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import { buildSendFlowJob } from "./send-flow-job"

/**
 * How long "the welcome flow was enqueued" is remembered per contact inbox.
 * It only has to outlive the retries of the incoming-message job that
 * enqueued it: a later message is never the first one anyway.
 */
const WELCOME_SENT_TTL_SECONDS = 7 * 24 * 60 * 60

const welcomeSentKey = (contactInboxId: string) =>
  `tiktok:welcome-sent:${contactInboxId}`

type StartTiktokWelcomeFlowProps = {
  /** Read BEFORE this message was saved (see {@link isFirstContactMessage}). */
  conversation: Pick<
    ConversationModel,
    "id" | "workspaceId" | "sourceId" | "firstCustomerMessageAt"
  >
  /** The stored message: the same row, and `createdAt`, on a redelivery. */
  message: Pick<MessageWithAttachments, "id" | "contactInboxId" | "createdAt">
  inboxChannel: string
  inboxId: string
}

/**
 * Whether the message is the contact's first in this direct conversation.
 * `firstCustomerMessageAt` is the time of the earliest contact message and
 * only moves earlier, so on the snapshot read before the save it is empty for
 * the first message — and equal to that message's time when a redelivery
 * reads it after the first attempt saved it. A contact created earlier with
 * no message (a TikTok ad or TikTok.me referral) still counts as first here.
 */
const isFirstContactMessage = (
  conversation: StartTiktokWelcomeFlowProps["conversation"],
  createdAt: Date,
): boolean =>
  conversation.firstCustomerMessageAt === null ||
  conversation.firstCustomerMessageAt >= createdAt

/**
 * A contact's first direct message on a TikTok account starts the account's
 * welcome flow, when one is set and still active. Returns whether it did (or
 * already had, on a redelivery), so Keywords and Default Reply skip that
 * message — the welcome flow is its answer.
 *
 * Runs on every delivery of the message, redeliveries included: when the
 * enqueue fails the job fails, and the retry enqueues again. The marker is
 * written only after a successful enqueue, so it never hides a flow that was
 * not queued, and it keeps a redelivery after success from sending it twice;
 * the job id also folds two concurrent attempts into one job.
 */
export async function startTiktokWelcomeFlow(
  props: StartTiktokWelcomeFlowProps,
): Promise<boolean> {
  const { conversation, message, inboxChannel, inboxId } = props
  if (
    inboxChannel !== channelTypes.enum.tiktok ||
    conversationKindOfSource(conversation.sourceId) !== "direct" ||
    !isFirstContactMessage(conversation, message.createdAt)
  ) {
    return false
  }

  const sentKey = welcomeSentKey(message.contactInboxId)
  if (await distributedStore.exists(sentKey)) {
    return true
  }

  const workspaceId = conversation.workspaceId
  const welcomeFlowId = await tiktokIntegrationService.findWelcomeFlowIdByInbox(
    { workspaceId, inboxId },
  )
  if (!welcomeFlowId) {
    return false
  }

  const flow = await flowService.findActiveById({
    workspaceId,
    id: welcomeFlowId,
  })
  if (!flow?.currentVersionId) {
    logger.warn(
      { workspaceId, inboxId, welcomeFlowId },
      "TikTok welcome flow is not published or inactive — falling back to normal routing",
    )
    return false
  }

  const job = buildSendFlowJob(
    {
      conversationId: conversation.id,
      contactInboxId: message.contactInboxId,
      flowId: welcomeFlowId,
    },
    {
      triggerMessageId: message.id,
      triggerMessageCreatedAt: message.createdAt,
      startedByContactMessage: true,
    },
  )
  await integrationQueue.add(job.type, job, {
    jobId: `tiktok-welcome-${message.contactInboxId}`,
  })
  await distributedStore.put(sentKey, true, WELCOME_SENT_TTL_SECONDS)
  return true
}
