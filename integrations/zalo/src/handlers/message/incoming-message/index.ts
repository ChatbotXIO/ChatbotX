import { ZALO_POSTBACK_TEXT_PREFIX } from "@chatbotx.io/flow-config"
import {
  type Context,
  contentTypes,
  type IncomingAttachment,
  type IncomingContact,
  type IncomingMessage,
  type MessageHandlers,
  messageTypes,
} from "@chatbotx.io/sdk"
import { getMessageAttachmentEntity } from "../../../api/message"
import { ZaloException } from "../../../lib/exception"
import { logger } from "../../../lib/logger"
import type { ZaloAuthValue, ZaloWebhookEvent } from "../../../schema"

/**
 * An attachment that fails to download is left out of the message, and a
 * photo-only message is then dropped entirely, so each failure is logged:
 * otherwise nothing shows that the contact sent anything.
 */
const logDroppedAttachments = ({
  msgId,
  attachmentTypes,
  results,
}: {
  msgId: string | undefined
  attachmentTypes: string[]
  results: PromiseSettledResult<unknown>[]
}) => {
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      logger.warn(
        { err: result.reason, msgId, attachmentType: attachmentTypes[index] },
        "Zalo attachment could not be downloaded; leaving it out",
      )
    }
  })
}

const getMessageAttachments = async (
  ctx: Context<ZaloAuthValue>,
  message: ZaloWebhookEvent["message"],
): Promise<IncomingAttachment[]> => {
  if (!message?.attachments) {
    return []
  }

  try {
    const downloadableAttachments = message.attachments.filter(
      (attachment) => attachment.payload.url,
    )
    const results = await Promise.allSettled(
      downloadableAttachments.map((attachment) =>
        getMessageAttachmentEntity({
          ctx,
          attachment,
        }),
      ),
    )

    logDroppedAttachments({
      msgId: message.msg_id,
      attachmentTypes: downloadableAttachments.map(
        (attachment) => attachment.type,
      ),
      results,
    })

    return results
      .filter(
        (
          result,
        ): result is PromiseFulfilledResult<IncomingAttachment | undefined> =>
          result.status === "fulfilled" && result.value !== undefined,
      )
      .map((result) => result.value as IncomingAttachment)
  } catch (error) {
    logger.error(error, "Error getting message attachments")
    return []
  }
}

export const receiveMessage: MessageHandlers<ZaloAuthValue>["receiveMessage"] =
  async (props) => {
    const {
      ctx,
      data: { payload },
    } = props

    const data = payload as ZaloWebhookEvent

    if (!(data.message && data.sender && data.recipient)) {
      return null
    }

    const entity = await getMessageEntity(ctx, data)
    if (!entity) {
      return null
    }
    const { message, postbackAction } = entity

    // Calculate conversation
    const sourceId = data.event_name.includes("user_send")
      ? data.sender.id
      : data.recipient.id

    const contact: IncomingContact = {
      sourceId,
    }

    return {
      message,
      contact,
      postbackAction,
      quickReplyAction: null,
      ref: null,
    }
  }

const getMessageEntity = async (
  ctx: Context<ZaloAuthValue>,
  event: ZaloWebhookEvent,
): Promise<{
  message: IncomingMessage
  postbackAction: string | null
} | null> => {
  if (!event.message?.msg_id) {
    throw new ZaloException("Missing msg_id in message event")
  }
  let message: IncomingMessage = {
    sourceId: event.message.msg_id,
    messageType: event.event_name.includes("user_send")
      ? messageTypes.enum.incoming
      : messageTypes.enum.outgoing,
    text: event.message?.text,
    contentType: contentTypes.enum.text,
    attachments: [],
  }

  switch (event.event_name) {
    case "user_send_text":
    case "oa_send_text":
    case "user_send_image":
    case "oa_send_image":
    case "user_send_sticker":
    case "oa_send_sticker":
    case "user_send_file":
    case "oa_send_file":
    case "user_send_audio":
      message.attachments = await getMessageAttachments(ctx, event.message)
      break
    // Undocumented by Zalo but confirmed in production: a GIF arrives as
    // `attachments[{ type: "gif", payload: { url, thumbnail } }]` with no
    // text, so it must be downloaded or the whole message is dropped below.
    case "user_send_gif":
    case "oa_send_gif":
    case "user_send_video":
    case "oa_send_video":
      message.attachments = await getMessageAttachments(ctx, event.message)
      if (message.attachments.length === 0) {
        logger.warn(
          { eventName: event.event_name, msgId: event.message.msg_id },
          "Zalo media message produced no attachment",
        )
      }
      break
    case "user_send_location": {
      const attachment = event.message?.attachments?.[0]
      message = {
        ...message,
        text: attachment?.payload?.coordinates
          ? `https://www.google.com/maps/search/?api=1&query=${attachment.payload.coordinates.latitude},${attachment.payload.coordinates.longitude}`
          : "Location",
        contentType: contentTypes.enum.location,
        attachments: await getMessageAttachments(ctx, event.message),
        contentAttributes: {
          latitude: attachment?.payload.coordinates?.latitude,
          longitude: attachment?.payload.coordinates?.longitude,
        },
      }
      break
    }
    default:
      break
  }

  if (!message.text && (message.attachments?.length ?? 0) === 0) {
    // Zalo sends some events (e.g. oa_send_template) with no text or
    // attachment — nothing to store, so drop it instead of failing the job.
    logger.warn(`Zalo message has no content: ${event.event_name}`)
    return null
  }

  // Detect postback action
  let postbackAction: string | null = null
  if (message.text?.startsWith(ZALO_POSTBACK_TEXT_PREFIX)) {
    postbackAction = message.text.slice(ZALO_POSTBACK_TEXT_PREFIX.length)
  }

  return { message, postbackAction }
}
