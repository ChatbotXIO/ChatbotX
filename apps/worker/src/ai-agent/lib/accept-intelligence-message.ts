import { conversationIntelligenceService } from "@chatbotx.io/business"
import type { MessageModel } from "@chatbotx.io/database/types"
import {
  type AIJobAcceptIntelligence,
  enqueueConversationIntelligence,
  enqueueIntelligenceAcceptance,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"

/**
 * Hands a failed acceptance to its own retried job. If even that enqueue
 * fails the message stays out of Insights: a crash or outage at both steps is
 * accepted as a loss rather than scanned for.
 */
export async function retryIntelligenceAcceptance(
  ref: AIJobAcceptIntelligence["data"],
) {
  try {
    await enqueueIntelligenceAcceptance(ref)
  } catch (err) {
    logger.warn(
      { err, workspaceId: ref.workspaceId, messageId: ref.messageId },
      "Conversation intelligence acceptance retry could not be queued",
    )
  }
}

/** Never retry a delivered send because analysis bookkeeping failed. */
export async function acceptIntelligenceMessage(message: MessageModel) {
  let job: Awaited<ReturnType<typeof conversationIntelligenceService.accept>>
  try {
    job = await conversationIntelligenceService.accept(message)
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: message.workspaceId,
        conversationId: message.conversationId,
        messageId: message.id,
      },
      "Conversation intelligence acceptance failed, retrying in a job",
    )
    await retryIntelligenceAcceptance({
      workspaceId: message.workspaceId,
      messageId: message.id,
      createdAt: new Date(message.createdAt).toISOString(),
    })
    return
  }
  if (!job) {
    return
  }
  try {
    await enqueueConversationIntelligence(job)
  } catch (err) {
    // The episode is already stored and due: the due-jobs schedule enqueues it.
    logger.warn(
      { err, workspaceId: job.workspaceId, episodeId: job.episodeId },
      "Conversation intelligence enqueue failed",
    )
  }
}
