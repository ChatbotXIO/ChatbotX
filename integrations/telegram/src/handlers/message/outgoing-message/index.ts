import {
  type SendAudioStepSchema,
  type SendCarouselStepSchema,
  type SendFileStepSchema,
  type SendImageStepSchema,
  type SendMultipleImagesStepSchema,
  type SendQuickReplyStepSchema,
  type SendTextStepSchema,
  type SendVideoStepSchema,
  type StepType,
  stepTypes,
} from "@chatbotx.io/flow-config"
import {
  contentTypes,
  type MessageHandlers,
  type SendFlowStepData,
  type SendFlowStepProps,
} from "@chatbotx.io/sdk"
import {
  sendTelegramAudio,
  sendTelegramDocument,
  sendTelegramMediaGroup,
  sendTelegramMessage,
  sendTelegramPhoto,
  sendTelegramVideo,
  sendTelegramVideoNote,
  sendTelegramVoice,
} from "../../../apis/bot"
import { MAX_INLINE_BUTTONS_PER_ROW } from "../../../constants"
import {
  messageSourceIdFor,
  withBusinessRoute,
} from "../../../lib/business-route"
import { fitsTelegramCaption } from "../../../lib/caption"
import { mapToChannelError } from "../../../lib/error-mapper"
import { logger } from "../../../lib/logger"
import type { TelegramAuthValue } from "../../../schema"
import {
  convertFlowStepAudio,
  convertFlowStepFile,
  convertFlowStepImage,
  convertFlowStepMultipleImages,
  convertFlowStepVideo,
} from "./send-attachment"
import {
  buildCanonicalInlineButton,
  buildInlineKeyboardFromButtons,
} from "./send-button"
import { convertFlowStepCarousel } from "./send-carousel"
import { convertFlowStepQuickReply } from "./send-quick-reply"
import { convertFlowStepText } from "./send-text"

export const handledFlowStepTypes = [
  stepTypes.enum.sendText,
  stepTypes.enum.sendImage,
  stepTypes.enum.sendVideo,
  stepTypes.enum.sendMultipleImages,
  stepTypes.enum.sendAudio,
  stepTypes.enum.sendFile,
  stepTypes.enum.sendGif,
  stepTypes.enum.sendQuickReply,
  stepTypes.enum.sendCarousel,
] as const satisfies readonly StepType[]

type FlowStepProps<Step extends SendFlowStepData> = Parameters<
  MessageHandlers<TelegramAuthValue, Step>["sendFlowStep"]
>[0]

const buildQuickReplyKeyboard = (
  quickReplies: Parameters<
    MessageHandlers<TelegramAuthValue>["sendMessage"]
  >[0]["data"]["quickReplies"],
) =>
  quickReplies && quickReplies.length > 0
    ? buildInlineKeyboardFromButtons(
        quickReplies.map(buildCanonicalInlineButton),
        MAX_INLINE_BUTTONS_PER_ROW,
      )
    : undefined

export const sendMessage: MessageHandlers<TelegramAuthValue>["sendMessage"] =
  async (props) => {
    const {
      ctx,
      data: { contact, message, quickReplies },
    } = props

    const route = withBusinessRoute(contact)
    const toSourceId = messageSourceIdFor(contact)
    const messageIds: string[] = []

    try {
      if (message.contentType === contentTypes.enum.text) {
        const attachments = message.attachments ?? []
        const imageAttachments = attachments.filter(
          (attachment) => attachment.fileType === "image",
        )
        const otherAttachments = attachments.filter(
          (attachment) => attachment.fileType !== "image",
        )
        const keyboard = buildQuickReplyKeyboard(quickReplies)

        // Text with exactly one image that fits a caption goes out as one
        // captioned photo, the way a person sends it from a Telegram app,
        // instead of a text message followed by a bare photo.
        const captionImage =
          message.text &&
          imageAttachments.length === 1 &&
          fitsTelegramCaption(message.text)
            ? imageAttachments[0]
            : undefined

        if (captionImage && message.text) {
          const messageId = await sendTelegramPhoto(
            ctx.auth,
            route({
              chat_id: contact.sourceId,
              photo: captionImage.url as string,
              caption: message.text,
              ...(keyboard ? { reply_markup: keyboard } : {}),
            }),
          )
          messageIds.push(toSourceId(messageId))
        } else {
          if (message.text) {
            const messageId = await sendTelegramMessage(
              ctx.auth,
              route({
                chat_id: contact.sourceId,
                text: message.text,
                reply_markup: keyboard,
              }),
            )
            messageIds.push(toSourceId(messageId))
          }

          // Multiple images in one outgoing message batch into a single
          // sendMediaGroup call (same mechanism the sendMultipleImages flow
          // step uses), instead of one sendPhoto call per image; every other
          // attachment type still sends as its own message.
          if (imageAttachments.length > 1) {
            const ids = await sendTelegramMediaGroup(
              ctx.auth,
              route({
                chat_id: contact.sourceId,
                media: imageAttachments.map((attachment) => ({
                  type: "photo" as const,
                  media: attachment.url as string,
                })),
              }),
            )
            messageIds.push(...ids.map(toSourceId))
          } else if (imageAttachments.length === 1) {
            const messageId = await sendTelegramPhoto(
              ctx.auth,
              route({
                chat_id: contact.sourceId,
                photo: imageAttachments[0].url as string,
              }),
            )
            messageIds.push(toSourceId(messageId))
          }
        }

        for (const attachment of otherAttachments) {
          switch (attachment.fileType) {
            case "video": {
              const messageId = await sendTelegramVideo(
                ctx.auth,
                route({
                  chat_id: contact.sourceId,
                  video: attachment.url as string,
                }),
              )
              messageIds.push(toSourceId(messageId))
              break
            }
            case "audio": {
              const messageId = await sendTelegramAudio(
                ctx.auth,
                route({
                  chat_id: contact.sourceId,
                  audio: attachment.url as string,
                }),
              )
              messageIds.push(toSourceId(messageId))
              break
            }
            default: {
              const messageId = await sendTelegramDocument(
                ctx.auth,
                route({
                  chat_id: contact.sourceId,
                  document: attachment.url as string,
                }),
              )
              messageIds.push(toSourceId(messageId))
              break
            }
          }
        }
      } else {
        const messageId = await sendTelegramMessage(
          ctx.auth,
          route({
            chat_id: contact.sourceId,
            text: message.text ?? "not handled yet",
          }),
        )
        messageIds.push(toSourceId(messageId))
      }
    } catch (error) {
      logger.error(error, "An error occurred while sending the message")
      throw mapToChannelError(error)
    }

    return {
      messageIds,
      sentCount: messageIds.length,
    }
  }

export const sendFlowStep: MessageHandlers<TelegramAuthValue>["sendFlowStep"] =
  async (props) => {
    const {
      ctx,
      data: { step, contact },
    } = props

    const route = withBusinessRoute(contact)
    const toSourceId = messageSourceIdFor(contact)
    const messageIds: string[] = []
    const push = (messageId: number) => {
      messageIds.push(toSourceId(messageId))
    }

    try {
      switch (step.stepType) {
        case stepTypes.enum.sendText: {
          for (const payload of convertFlowStepText(
            props as FlowStepProps<SendTextStepSchema>,
          )) {
            push(await sendTelegramMessage(ctx.auth, route(payload)))
          }
          break
        }
        case stepTypes.enum.sendImage: {
          for (const payload of convertFlowStepImage(
            props as FlowStepProps<SendImageStepSchema>,
          )) {
            push(await sendTelegramPhoto(ctx.auth, route(payload)))
          }
          break
        }
        case stepTypes.enum.sendMultipleImages: {
          for (const payload of convertFlowStepMultipleImages(
            props as FlowStepProps<SendMultipleImagesStepSchema>,
          )) {
            const ids = await sendTelegramMediaGroup(ctx.auth, route(payload))
            messageIds.push(...ids.map(toSourceId))
          }
          break
        }
        case stepTypes.enum.sendVideo: {
          for (const payload of convertFlowStepVideo(
            props as FlowStepProps<SendVideoStepSchema>,
          )) {
            if ("video_note" in payload) {
              push(await sendTelegramVideoNote(ctx.auth, route(payload)))
            } else if ("video" in payload) {
              push(await sendTelegramVideo(ctx.auth, route(payload)))
            } else {
              push(await sendTelegramMessage(ctx.auth, route(payload)))
            }
          }
          break
        }
        case stepTypes.enum.sendAudio: {
          for (const payload of convertFlowStepAudio(
            props as FlowStepProps<SendAudioStepSchema>,
          )) {
            if ("voice" in payload) {
              push(await sendTelegramVoice(ctx.auth, route(payload)))
            } else {
              push(await sendTelegramAudio(ctx.auth, route(payload)))
            }
          }
          break
        }
        case stepTypes.enum.sendFile: {
          for (const payload of convertFlowStepFile(
            props as FlowStepProps<SendFileStepSchema>,
          )) {
            push(await sendTelegramDocument(ctx.auth, route(payload)))
          }
          break
        }
        case stepTypes.enum.sendGif: {
          if ("url" in step) {
            push(
              await sendTelegramDocument(
                ctx.auth,
                route({
                  chat_id: contact.sourceId,
                  document: step.url as string,
                  reply_markup: buildQuickReplyKeyboard(
                    props.data.quickReplies,
                  ),
                }),
              ),
            )
          }
          break
        }
        case stepTypes.enum.sendQuickReply: {
          for (const payload of convertFlowStepQuickReply(
            props as FlowStepProps<SendQuickReplyStepSchema>,
          )) {
            push(await sendTelegramMessage(ctx.auth, route(payload)))
          }
          break
        }
        case stepTypes.enum.sendCarousel: {
          for (const payload of convertFlowStepCarousel(
            props as SendFlowStepProps<
              TelegramAuthValue,
              SendCarouselStepSchema
            >,
          )) {
            if ("photo" in payload) {
              push(await sendTelegramPhoto(ctx.auth, route(payload)))
            } else {
              push(await sendTelegramMessage(ctx.auth, route(payload)))
            }
          }
          break
        }
        default:
          throw new Error(`Unsupported Telegram flow step: ${step.stepType}`)
      }
    } catch (error) {
      logger.error(error, "An error occurred while sending flow step")
      throw mapToChannelError(error)
    }

    return {
      messageIds,
      sentCount: messageIds.length,
    }
  }
