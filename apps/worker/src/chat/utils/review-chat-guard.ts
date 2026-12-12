import {
  type ReviewModerationOperation,
  reviewModerationDecision,
} from "@chatbotx.io/business/review/moderation-policy"
import type {
  ConversationModel,
  MessageModel,
} from "@chatbotx.io/database/types"
import type { ParsedError } from "@chatbotx.io/sdk"
import { conversationKindOfSource } from "@chatbotx.io/utils/conversation"
import type { ChatJobData } from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"

/** `ChannelError.code` of a refused `sendChannelMessage`: already logged by the guard. */
export const REVIEW_CHAT_JOB_REFUSED_CODE = "reviewChatJobRefused"

type ReviewChatJobMessage = Pick<
  MessageModel,
  "id" | "type" | "messageType" | "parentId" | "contentAttributes" | "sourceId"
> & { parentCreatedAt?: Date | null }

/**
 * The review message itself is the incoming comment whose `sourceId` is the
 * review's provider key. An unknown key (the review row is gone) never matches,
 * so a missing review refuses what it cannot prove is not the root.
 */
const mayBeReviewRoot = (
  message: ReviewChatJobMessage | undefined,
  reviewKey: string | null | undefined,
): boolean => !reviewKey || message?.sourceId === reviewKey

/** `reviewModerationDecision` applied to a worker job; the review message is told from a comment by its key. */
const moderationRefusal = (
  operation: ReviewModerationOperation,
  message: ReviewChatJobMessage | undefined,
  reviewKey: string | null | undefined,
): string | null => {
  const decision = reviewModerationDecision({
    operation,
    messageType: message?.messageType,
  })
  if (decision.outcome === "refuse") {
    return decision.reason
  }
  return decision.outcome === "allowUnlessReviewRoot" &&
    mayBeReviewRoot(message, reviewKey)
    ? "reviewRoot"
    : null
}

const refusalOf = (props: {
  action: ChatJobData["type"]
  conversation: Pick<ConversationModel, "sourceId">
  message?: ReviewChatJobMessage
  privateReplyParentConversation?: Pick<ConversationModel, "sourceId"> | null
  reviewKey?: string | null
}): string | null => {
  const {
    action,
    conversation,
    message,
    privateReplyParentConversation,
    reviewKey,
  } = props

  if (
    action === "sendChannelMessage" &&
    privateReplyParentConversation &&
    conversationKindOfSource(privateReplyParentConversation.sourceId) ===
      "review"
  ) {
    return "privateReplyToReviewComment"
  }
  if (conversationKindOfSource(conversation.sourceId) !== "review") {
    return null
  }

  switch (action) {
    case "sendChannelMessage": {
      if (message?.type !== "comment") {
        return "notAComment"
      }
      if (!(message.parentId && message.parentCreatedAt)) {
        return "noReplyTarget"
      }
      if (message.contentAttributes?.isPrivateReply === true) {
        return "privateReply"
      }
      if (message.contentAttributes?.replyToCommentId) {
        return "callerReplyToCommentId"
      }
      return null
    }
    case "editChannelMessage":
      return moderationRefusal("edit", message, reviewKey)
    case "deleteChannelMessage":
      return moderationRefusal("delete", message, reviewKey)
    case "changeChannelMessageState":
      return moderationRefusal("changeState", message, reviewKey)
    default:
      return "notSupportedInReviewConversation"
  }
}

/**
 * The last line before a chat job touches a review conversation. `null` means
 * the job may go on; a string is the reason it must stop (and has been logged).
 * Callers refuse at their own settlement boundary: the guard decides, it never
 * throws.
 */
export const checkReviewChatJob = (props: {
  action: ChatJobData["type"]
  conversation: Pick<ConversationModel, "id" | "sourceId">
  message?: ReviewChatJobMessage
  /** `sendChannelMessage` only: the conversation holding the comment a private reply answers. */
  privateReplyParentConversation?: Pick<ConversationModel, "sourceId"> | null
  /**
   * Delete and change-state only: the `providerReviewKey` of the conversation's
   * review (read once by the id in the conversation source), which identifies the
   * review message. Omit it and no incoming message is allowed.
   */
  reviewKey?: string | null
}): string | null => {
  const reason = refusalOf(props)
  if (reason) {
    logger.warn(
      {
        action: props.action,
        conversationId: props.conversation.id,
        messageId: props.message?.id,
        reason,
      },
      REVIEW_CHAT_JOB_REFUSED_CODE,
    )
  }
  return reason
}

/**
 * The canary signal for plan assumption A1 (does a review's `post_id` accept
 * `POST /{post_id}/comments`): one line per reply to the review message itself,
 * how it ended and, when the provider refused it, the code / subcode / type it
 * sent. Never the text.
 */
export const logReviewReply = (
  props: { conversationId: string; messageId: string } & (
    | { outcome: "sent" }
    | { outcome: "failed"; error: ParsedError }
  ),
): void => {
  logger.info(
    {
      event: "reviewReply",
      conversationId: props.conversationId,
      messageId: props.messageId,
      outcome: props.outcome,
      ...(props.outcome === "failed" && {
        code: props.error.code,
        subcode: props.error.subcode,
        type: props.error.type,
      }),
    },
    "reviewReply",
  )
}
