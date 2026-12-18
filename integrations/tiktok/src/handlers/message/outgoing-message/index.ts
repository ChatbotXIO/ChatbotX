import {
  type SendImageStepSchema,
  type SendMultipleImagesStepSchema,
  type SendTextStepSchema,
  type StepType,
  stepTypes,
} from "@chatbotx.io/flow-config"
import {
  assertManualSendWindowOpen,
  ChannelErrorCategory,
  type MessageHandlers,
  rejectedBeforeSend,
} from "@chatbotx.io/sdk"
import { isImageSendAllowed } from "../../../apis/capability"
import { sendMessage as sendMessageApi } from "../../../apis/message"
import { mapToChannelError } from "../../../lib/error-mapper"
import { requireConversationId } from "../../../lib/guards"
import { logger } from "../../../lib/logger"
import type { TiktokAuthValue } from "../../../schema"
import { uploadAndBuildImagePayload } from "./send-media"
import { convertFlowStepText } from "./send-text"

type SendMessageData = Parameters<
  MessageHandlers<TiktokAuthValue>["sendMessage"]
>[0]["data"]

function assertTiktokManualSendWindowOpen(
  contact: SendMessageData["contact"],
  sendFrom: SendMessageData["sendFrom"],
): void {
  assertManualSendWindowOpen({
    channel: "tiktok",
    sendFrom,
    lastIncomingMessageAt: contact.lastIncomingMessageAt,
    code: "tiktok_messaging_window_closed",
    message:
      "Cannot send a TikTok message more than 48 hours after the contact's last message",
  })
}

export const handledFlowStepTypes = [
  stepTypes.enum.sendText,
  stepTypes.enum.sendImage,
  stepTypes.enum.sendMultipleImages,
] as const satisfies readonly StepType[]

export const sendMessage: MessageHandlers<TiktokAuthValue>["sendMessage"] =
  async (props) => {
    const {
      ctx,
      data: { contact, message, sendFrom },
    } = props

    // Last-line gate: the window can close while the job waits in the queue.
    assertTiktokManualSendWindowOpen(contact, sendFrom)

    const businessId = ctx.auth.metadata.openId
    const messageIds: string[] = []
    let sentCount = 0

    try {
      const conversationId = requireConversationId(contact.sourceConversationId)

      // Asked before anything is sent, so a conversation that takes no images
      // fails the whole send with a reason instead of sending only its text.
      const hasImage = (message.attachments ?? []).some(
        (attachment) => attachment.fileType === "image" && attachment.url,
      )
      if (
        hasImage &&
        !(await isImageSendAllowed(
          ctx.auth.tokens.accessToken,
          businessId,
          conversationId,
        ))
      ) {
        throw rejectedBeforeSend(
          "TikTok does not accept images in this conversation",
          ChannelErrorCategory.PAYLOAD_INVALID,
        )
      }

      if (message.text) {
        const messageId = await sendMessageApi(ctx.auth.tokens.accessToken, {
          business_id: businessId,
          recipient_type: "CONVERSATION",
          recipient: conversationId,
          message_type: "TEXT",
          text: { body: message.text },
        })
        sentCount += 1
        if (messageId) {
          messageIds.push(messageId)
        }
      }

      for (const attachment of message.attachments ?? []) {
        if (attachment.fileType === "image") {
          if (!attachment.url) {
            continue
          }
          const payload = await uploadAndBuildImagePayload(
            ctx.auth.tokens.accessToken,
            businessId,
            conversationId,
            attachment.url,
            attachment.name ?? undefined,
          )
          const messageId = await sendMessageApi(
            ctx.auth.tokens.accessToken,
            payload,
          )
          sentCount += 1
          if (messageId) {
            messageIds.push(messageId)
          }
        }
      }
    } catch (error) {
      logger.error(error, "An error occurred while sending TikTok message")
      throw mapToChannelError(error)
    }

    return { messageIds, sentCount }
  }

export const sendFlowStep: MessageHandlers<TiktokAuthValue>["sendFlowStep"] =
  async (props) => {
    const {
      ctx,
      data: { contact, step, sendFrom },
    } = props

    assertTiktokManualSendWindowOpen(contact, sendFrom)

    const businessId = ctx.auth.metadata.openId
    const messageIds: string[] = []
    let sentCount = 0

    try {
      const conversationId = requireConversationId(contact.sourceConversationId)

      switch (step.stepType) {
        case stepTypes.enum.sendText: {
          for (const payload of convertFlowStepText(
            businessId,
            props as Parameters<
              MessageHandlers<
                TiktokAuthValue,
                SendTextStepSchema
              >["sendFlowStep"]
            >[0],
          )) {
            const messageId = await sendMessageApi(
              ctx.auth.tokens.accessToken,
              payload,
            )
            sentCount += 1
            if (messageId) {
              messageIds.push(messageId)
            }
          }
          break
        }
        case stepTypes.enum.sendImage: {
          const payload = await uploadAndBuildImagePayload(
            ctx.auth.tokens.accessToken,
            businessId,
            conversationId,
            (step as SendImageStepSchema).url,
          )
          const messageId = await sendMessageApi(
            ctx.auth.tokens.accessToken,
            payload,
          )
          sentCount += 1
          if (messageId) {
            messageIds.push(messageId)
          }
          break
        }
        case stepTypes.enum.sendMultipleImages: {
          for (const image of (step as SendMultipleImagesStepSchema).images) {
            const payload = await uploadAndBuildImagePayload(
              ctx.auth.tokens.accessToken,
              businessId,
              conversationId,
              image.url,
            )
            const messageId = await sendMessageApi(
              ctx.auth.tokens.accessToken,
              payload,
            )
            sentCount += 1
            if (messageId) {
              messageIds.push(messageId)
            }
          }
          break
        }
        default:
          throw new Error(`Unsupported TikTok flow step: ${step.stepType}`)
      }
    } catch (error) {
      logger.error(error, "An error occurred while sending TikTok flow step")
      throw mapToChannelError(error)
    }

    return { messageIds, sentCount }
  }
