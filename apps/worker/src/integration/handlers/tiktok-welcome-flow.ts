import { flowService, tiktokIntegrationService } from "@chatbotx.io/business"
import type { MessageWithAttachments } from "@chatbotx.io/database/repositories"
import type { ConversationModel } from "@chatbotx.io/database/types"
import { channelTypes } from "@chatbotx.io/utils/channel"
import { integrationQueue } from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import { buildSendFlowJob } from "./send-flow-job"

type StartTiktokWelcomeFlowProps = {
  conversation: ConversationModel
  message: MessageWithAttachments
  inboxChannel: string
  inboxId: string
  isNewContact: boolean
  isFromContact: boolean
}

/**
 * A TikTok contact's first message starts the account's welcome flow, when
 * one is set and still active. Returns whether it did, so the caller skips
 * Keywords and Default Reply for that message — the welcome flow is the answer.
 *
 * `isNewContact` is false on a retry once the contact is saved, and the job id
 * is keyed on the contact inbox, so the welcome flow is sent at most once.
 */
export async function startTiktokWelcomeFlow(
  props: StartTiktokWelcomeFlowProps,
): Promise<boolean> {
  const {
    conversation,
    message,
    inboxChannel,
    inboxId,
    isNewContact,
    isFromContact,
  } = props
  if (
    !(isNewContact && isFromContact) ||
    inboxChannel !== channelTypes.enum.tiktok
  ) {
    return false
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
  return true
}
