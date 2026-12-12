import {
  ChannelErrorCategory,
  type CommentHandlers,
  isGraphApiRejection,
  rejectedBeforeSend,
  toDeliveryError,
} from "@chatbotx.io/sdk"
import { sendPrivateReplyMessage } from "../../apis/comment"
import { mapToChannelError } from "../../lib/error-mapper"
import { logger } from "../../lib/logger"
import type { InstagramAuthValue } from "../../schema"
import { convertMessage } from "../message/outgoing-message"

export const sendPrivateReply: CommentHandlers<InstagramAuthValue>["sendPrivateReply"] =
  async (props) => {
    const {
      ctx,
      data: { message },
    } = props

    const replyToCommentId = message.contentAttributes?.replyToCommentId
    if (typeof replyToCommentId !== "string") {
      throw rejectedBeforeSend(
        "Cannot send private reply: replyToCommentId is missing. The outgoing message must be linked to a parent comment.",
        ChannelErrorCategory.PAYLOAD_INVALID,
      )
    }

    // Same text/attachment-to-Send-API-message conversion the regular
    // sendMessage handler uses — one yielded item per text/attachment, since
    // Meta's Send API only accepts one of either per call.
    const instagramMessages = [...convertMessage(message)]
    if (instagramMessages.length === 0) {
      logger.warn(
        { replyToCommentId },
        "sendPrivateReply: message has no text or attachments — skipping API call",
      )
      return { messageIds: [], sentCount: 0 }
    }

    const messageIds: string[] = []
    let sentCount = 0
    try {
      for (const instagramMessage of instagramMessages) {
        const result = await sendPrivateReplyMessage(
          ctx.auth,
          replyToCommentId,
          instagramMessage,
        )
        sentCount += 1
        if (result.message_id) {
          messageIds.push(result.message_id)
        }
      }
      return { messageIds, sentCount }
    } catch (error) {
      logger.error(error, "An error occurred while sending the private reply")
      // `sentCount` is the local tally the caller never sees on a throw, so it
      // rides on the error: the worker undoes its pre-send marker only when
      // nothing was accepted.
      const channelError = mapToChannelError(error)
      throw toDeliveryError(channelError, {
        acceptedCount: sentCount,
        providerRejected: isGraphApiRejection(channelError),
      })
    }
  }
