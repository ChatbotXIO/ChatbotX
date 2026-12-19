import {
  type SendFileStepSchema,
  type SendGifStepSchema,
  type SendImageStepSchema,
  type SendMultipleImagesStepSchema,
  type SendTextStepSchema,
  type StepType,
  stepTypes,
} from "@chatbotx.io/flow-config"
import type {
  MessageButtonTemplate,
  MessageHandlers,
  OutgoingContact,
  OutgoingMessage,
  SendFlowStepProps,
} from "@chatbotx.io/sdk"
import { sendMessageToZaloOA, uploadAttachment } from "../../../api/message"
import { MAX_BUTTONS } from "../../../constants"
import { mapToChannelError } from "../../../lib/error-mapper"
import { logger } from "../../../lib/logger"
import type { ZaloAuthValue } from "../../../schema/definition"
import type {
  MessageTemplate,
  ZaloSendMessageRequest,
} from "../../../schema/webhook"
import { getCanonicalButtonTemplate } from "./send-button"
import { convertFlowStepFile } from "./send-file"
import {
  convertFlowStepImage,
  convertFlowStepMultipleImages,
} from "./send-image"
import { convertFlowStepText } from "./send-text"
import { readZnsTemplate, trySendZns } from "./send-zns"

export const handledFlowStepTypes = [
  stepTypes.enum.sendText,
  stepTypes.enum.sendImage,
  stepTypes.enum.sendGif,
  stepTypes.enum.sendMultipleImages,
  stepTypes.enum.sendFile,
] as const satisfies readonly StepType[]

export const sendMessage: MessageHandlers<ZaloAuthValue>["sendMessage"] =
  async (props) => {
    const {
      ctx,
      data: { contact, message, quickReplies },
    } = props
    const zns = readZnsTemplate(message)
    if (zns) {
      const sent = await trySendZns(ctx.auth, zns)
      if (sent) {
        logger.info(`ZNS sent for Zalo OA UID: ${contact.sourceId}`)
        return {
          messageIds: sent.msgId ? [sent.msgId] : [],
          sentCount: 1,
        }
      }
    }
    const messageIds: string[] = []
    let sentCount = 0
    try {
      for await (const zaloMessage of convertMessageToZaloMessage(
        ctx.auth,
        message,
        quickReplies,
      )) {
        const payload = buildMessagePayload(contact, zaloMessage)
        const response = await sendMessageToZaloOA(ctx.auth, payload)
        sentCount += 1
        if (response.data?.message_id) {
          messageIds.push(response.data.message_id)
        }
        logger.info(`Message sent for Zalo OA UID: ${contact.sourceId}`)
      }
    } catch (error) {
      logger.error(error, "An error occurred while sending the message")
      throw mapToChannelError(error)
    }

    // Returning the provider ids lets the worker backfill the row's sourceId,
    // so the oa_send_* webhook echo dedups instead of inserting a duplicate.
    return {
      messageIds,
      sentCount,
    }
  }

/**
 * The buttons a direct message carries (an Inbox booking link, a questionnaire
 * answer), as Zalo template buttons on the text. Without them the contact gets
 * the prompt with nothing to tap. Zalo takes at most `MAX_BUTTONS`.
 */
const toTextAttachment = (
  quickReplies: MessageButtonTemplate[] | undefined,
): MessageTemplate["attachment"] => {
  const buttons = (quickReplies ?? [])
    .slice(0, MAX_BUTTONS)
    .map(getCanonicalButtonTemplate)
  if (buttons.length === 0) {
    return
  }
  if ((quickReplies?.length ?? 0) > MAX_BUTTONS) {
    logger.warn(
      { total: quickReplies?.length, kept: MAX_BUTTONS },
      `Zalo template buttons support at most ${MAX_BUTTONS}; truncating extra buttons`,
    )
  }
  return { type: "template", payload: { buttons } }
}

export async function* convertMessageToZaloMessage(
  auth: ZaloAuthValue,
  message: OutgoingMessage,
  quickReplies?: MessageButtonTemplate[],
): AsyncGenerator<MessageTemplate> {
  const attachments = message.attachments ?? []
  if (!message.text && attachments.length === 0) {
    throw new Error("Unsupported message type or missing content")
  }

  // Every attachment is uploaded before anything is sent: a bad file then
  // fails the whole send up front, so a retry never re-sends the text.
  const attachmentMessages: MessageTemplate[] = []
  for (const attachment of attachments) {
    attachmentMessages.push(await uploadZaloAttachment(auth, attachment))
  }

  // Zalo carries text and media in separate messages, so a reply with both
  // goes out as the text first, then one message per attachment.
  if (message.text) {
    const attachment = toTextAttachment(quickReplies)
    yield attachment
      ? { text: message.text, attachment }
      : { text: message.text }
  }
  yield* attachmentMessages
}

const uploadZaloAttachment = async (
  auth: ZaloAuthValue,
  attachment: NonNullable<OutgoingMessage["attachments"]>[number],
): Promise<MessageTemplate> => {
  if (attachment.fileType === "image") {
    // A GIF goes through Zalo's GIF upload (up to 5 MB, with its size), so it
    // stays animated; the image upload takes 1 MB JPEG and PNG only.
    const mediaType = attachment.mimeType === "image/gif" ? "gif" : "image"
    const {
      data: { attachment_id, width, height },
    } = await uploadAttachment(
      auth,
      mediaType,
      attachment.url as string,
      attachment.name ?? undefined,
    )
    return {
      attachment: {
        type: "template",
        payload: {
          template_type: "media",
          elements: [
            mediaType === "gif"
              ? { media_type: mediaType, attachment_id, width, height }
              : { media_type: mediaType, attachment_id },
          ],
        },
      },
    }
  }
  if (attachment.fileType === "file") {
    const {
      data: { token },
    } = await uploadAttachment(
      auth,
      "file",
      attachment.url as string,
      attachment.name ?? undefined,
    )
    return {
      attachment: {
        type: "file",
        payload: {
          token: token as string,
        },
      },
    }
  }
  throw new Error(`Unsupported attachment type: ${attachment.fileType}`)
}

const buildMessagePayload = (
  contact: OutgoingContact,
  message: MessageTemplate,
): ZaloSendMessageRequest => {
  const recipientId = contact.sourceId

  if (!recipientId?.trim()) {
    throw new Error("Recipient ID is required and cannot be empty")
  }

  return {
    recipient: { user_id: recipientId },
    message,
  }
}

export async function* convertFlowStepToZaloMessage(
  props: Parameters<MessageHandlers<ZaloAuthValue>["sendFlowStep"]>[0],
): AsyncGenerator<MessageTemplate> {
  const {
    data: { step },
  } = props
  switch (step.stepType) {
    case stepTypes.enum.sendText:
      yield* convertFlowStepText(
        props as SendFlowStepProps<ZaloAuthValue, SendTextStepSchema>,
      )
      break
    case stepTypes.enum.sendImage:
    case stepTypes.enum.sendGif:
      yield* await convertFlowStepImage(
        props as SendFlowStepProps<
          ZaloAuthValue,
          SendImageStepSchema | SendGifStepSchema
        >,
      )
      break
    case stepTypes.enum.sendMultipleImages:
      yield* convertFlowStepMultipleImages(
        props as SendFlowStepProps<ZaloAuthValue, SendMultipleImagesStepSchema>,
      )
      break
    case stepTypes.enum.sendFile:
      yield* await convertFlowStepFile(
        props as SendFlowStepProps<ZaloAuthValue, SendFileStepSchema>,
      )
      break
    default:
      throw new Error(`Unsupported Zalo flow step: ${step.stepType}`)
  }
}

export const sendFlowStep: MessageHandlers<ZaloAuthValue>["sendFlowStep"] =
  async (props) => {
    const {
      ctx,
      data: { contact },
    } = props
    const messageIds: string[] = []
    let sentCount = 0
    try {
      for await (const zaloMessage of convertFlowStepToZaloMessage(props)) {
        const response = await sendMessageToZaloOA(
          ctx.auth,
          buildMessagePayload(contact, zaloMessage),
        )
        sentCount += 1
        if (response.data?.message_id) {
          messageIds.push(response.data.message_id)
        }
        logger.info(`Message sent for ID: ${contact.sourceId}`)
      }
    } catch (error) {
      logger.error(error, "An error occurred while sending the message")
      throw mapToChannelError(error)
    }

    return {
      messageIds,
      sentCount,
    }
  }
