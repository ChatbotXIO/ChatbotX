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
  assertCommentPrivateReplyFollowUpDeliverable,
  ChannelError,
  ChannelErrorCategory,
  contentTypes,
  isGraphApiRejection,
  isMessageChannelPostEntity,
  type MessageHandlers,
  type OutgoingContact,
  type OutgoingMessage,
  resolveMessagingWindow,
  type SendFlowStepProps,
  toDeliveryError,
} from "@chatbotx.io/sdk"
import {
  type RateUsage,
  rateUsageFromError,
  worstRateUsage,
} from "@chatbotx.io/utils/meta-usage"
import { isManualSend, type SendFrom } from "@chatbotx.io/utils/send-from"
import { sendPrivateReplyMessage } from "../../../apis/comment"
import {
  type SentMessageResponse,
  sendMessage as sendMessageApi,
} from "../../../apis/message"
import { mapToChannelError } from "../../../lib/error-mapper"
import { logger } from "../../../lib/logger"
import {
  INSTAGRAM_MESSAGE_METADATA,
  type InstagramAuthValue,
  type InstagramMessageAttachmentPayload,
  type InstagramSendMessage,
  type InstagramSendMessageRequest,
} from "../../../schema"
import { convertCanonicalQuickReplies } from "./canonical-quick-replies"
import {
  getAttachmentTemplate,
  toMediaShareAttachment,
} from "./send-attachment"
import { convertFlowStepCarousel } from "./send-carousel"
import { convertFlowStepChannelPost } from "./send-channel-post"
import { convertFlowStepFile } from "./send-file"
import { convertFlowStepGif } from "./send-gif"
import { convertFlowStepMedia } from "./send-media"
import { convertFlowStepMultipleImages } from "./send-multiple-images"
import { convertFlowStepQuickReply } from "./send-quick-reply"
import { convertFlowStepText } from "./send-text"

type InstagramMessagingPolicy = {
  messagingType: "MESSAGE_TAG" | "RESPONSE"
  tag?: "HUMAN_AGENT"
}

export function resolveMessagingPolicy(props: {
  contact: OutgoingContact
  now?: Date | number
  sendFrom?: SendFrom
}): InstagramMessagingPolicy {
  const { contact, sendFrom } = props

  const { state } = resolveMessagingWindow({
    channel: "instagram",
    isDirect: true,
    lastIncomingMessageAt: contact.lastIncomingMessageAt,
    now: props.now,
  })

  if (!isManualSend(sendFrom)) {
    // Automation keeps the strict 24h rule: anything past the standard window
    // (humanAgent or closed) is refused.
    if (state === "humanAgent" || state === "closed") {
      throw new ChannelError(
        "Cannot send an Instagram automated message outside the 24-hour response window",
        ChannelErrorCategory.PAYLOAD_INVALID,
        { code: "instagram_response_window_expired" },
      )
    }
    return { messagingType: "RESPONSE" }
  }

  if (state === "humanAgent") {
    return { messagingType: "MESSAGE_TAG", tag: "HUMAN_AGENT" }
  }
  if (state !== "closed") {
    return { messagingType: "RESPONSE" }
  }

  throw new ChannelError(
    "Cannot send an Instagram inbox message more than 7 days after the last incoming message",
    ChannelErrorCategory.PAYLOAD_INVALID,
    { code: "instagram_human_agent_window_expired" },
  )
}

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
  stepTypes.enum.sendChannelPost,
] as const satisfies readonly StepType[]

export const sendMessage: MessageHandlers<InstagramAuthValue>["sendMessage"] =
  async (props) => {
    const {
      ctx,
      data: { contact, message, quickReplies, sendFrom },
    } = props

    const policy = resolveMessagingPolicy({ contact, sendFrom })
    const messageIds: string[] = []
    let sentCount = 0
    const rateUsageReadings: (RateUsage | undefined)[] = []
    try {
      const instagramMessages = [...convertMessage(message)]
      const lastMessage = instagramMessages.at(-1)
      if (lastMessage && quickReplies && quickReplies.length > 0) {
        lastMessage.quick_replies = convertCanonicalQuickReplies(quickReplies)
      }
      for (const instagramMessage of instagramMessages) {
        const payload = buildMessagePayload(contact, instagramMessage, policy)
        const response = await sendMessageApi(ctx.auth, payload)
        sentCount += 1
        rateUsageReadings.push(response.rateUsage)
        if (response.message_id) {
          messageIds.push(response.message_id)
        }
        logger.info(`Message sent for IGSID: ${contact.sourceId}`)
      }
    } catch (error) {
      logger.error(error, "An error occurred while sending the message")
      throw mapToChannelError(error).setRateUsage(rateUsageFromError(error))
    }

    // Return the Send API message id(s). The worker persists messageIds[0] as
    // the Message row's sourceId so the Instagram message_echo (coexist) dedups
    // against this row instead of inserting a duplicate.
    const rateUsage = worstRateUsage(rateUsageReadings)
    return {
      messageIds,
      sentCount,
      ...(rateUsage && { rateUsage }),
    }
  }

export function* convertMessage(
  message: OutgoingMessage,
): Generator<InstagramSendMessage> {
  // A post share sends the post itself: the row carries no text for it.
  if (
    isMessageChannelPostEntity(message.contentAttributes) &&
    message.contentAttributes.shareMode === "nativeMedia"
  ) {
    yield {
      attachment: toMediaShareAttachment(
        message.contentAttributes.externalPostId,
      ),
    }
    return
  }
  if (message.contentType === contentTypes.enum.text) {
    if (message.text) {
      yield {
        text: message.text,
      }
    }
    // Multiple images in one outgoing message batch into a single Send API
    // call via `attachments[]` (same mechanism the sendMultipleImages flow
    // step uses), instead of one message per image; every other attachment
    // type still sends as its own message.
    const attachments = message.attachments || []
    const imageAttachments = attachments.filter(
      (attachment) => attachment.fileType === "image",
    )
    const otherAttachments = attachments.filter(
      (attachment) => attachment.fileType !== "image",
    )

    if (imageAttachments.length > 1) {
      yield {
        attachments: imageAttachments.map((attachment) =>
          getAttachmentTemplate(attachment.url as string, "image"),
        ),
      }
    } else if (imageAttachments.length === 1) {
      yield {
        attachment: getAttachmentTemplate(
          imageAttachments[0].url as string,
          "image",
        ),
      }
    }

    for (const attachment of otherAttachments) {
      switch (attachment.fileType) {
        case "video":
          yield {
            attachment: getAttachmentTemplate(
              attachment.url as string,
              "video",
            ),
          }
          continue
        case "audio":
          yield {
            attachment: getAttachmentTemplate(
              attachment.url as string,
              "audio",
            ),
          }
          continue
        default:
          yield {
            attachment: getAttachmentTemplate(attachment.url as string, "file"),
          }
          continue
      }
    }
  } else {
    yield {
      text: message.text ?? "not handled yet",
    }
  }
}

const buildMessagePayload = (
  contact: OutgoingContact,
  message: InstagramMessageAttachmentPayload | InstagramSendMessage,
  policy?: InstagramMessagingPolicy,
): InstagramSendMessageRequest => {
  const recipientId = contact.sourceId

  if (!recipientId) {
    throw new Error("Missing recipient ID in conversation")
  }

  return {
    recipient: { id: recipientId },
    message: {
      ...message,
      metadata: INSTAGRAM_MESSAGE_METADATA,
    },
    messaging_type: policy?.messagingType,
    tag: policy?.tag,
  }
}

export async function* convertFlowStep(
  props: SendFlowStepProps<InstagramAuthValue>,
): AsyncGenerator<InstagramMessageAttachmentPayload | InstagramSendMessage> {
  const {
    data: { step },
  } = props

  switch (step.stepType) {
    case stepTypes.enum.sendText:
      yield* convertFlowStepText(
        props as SendFlowStepProps<InstagramAuthValue, SendTextStepSchema>,
      ) as Generator<InstagramMessageAttachmentPayload | InstagramSendMessage>
      break
    case stepTypes.enum.sendImage:
    case stepTypes.enum.sendVideo:
      yield* convertFlowStepMedia(
        props as SendFlowStepProps<
          InstagramAuthValue,
          SendImageStepSchema | SendVideoStepSchema
        >,
      )
      break
    case stepTypes.enum.sendMultipleImages:
      yield* convertFlowStepMultipleImages(
        props as SendFlowStepProps<
          InstagramAuthValue,
          SendMultipleImagesStepSchema
        >,
      )
      break
    case stepTypes.enum.sendAudio:
    case stepTypes.enum.sendFile:
      await (yield* convertFlowStepFile(
        props as SendFlowStepProps<
          InstagramAuthValue,
          SendAudioStepSchema | SendFileStepSchema
        >,
      ))
      break
    case stepTypes.enum.sendGif:
      yield* convertFlowStepGif(
        step.url,
        props.data.quickReplies ?? [],
      ) as Generator<InstagramSendMessage>
      break
    case stepTypes.enum.sendQuickReply:
      yield* convertFlowStepQuickReply(
        props as SendFlowStepProps<
          InstagramAuthValue,
          SendQuickReplyStepSchema
        >,
      ) as Generator<InstagramSendMessage>
      break
    case stepTypes.enum.sendCarousel:
      yield* convertFlowStepCarousel(
        props as SendFlowStepProps<InstagramAuthValue, SendCarouselStepSchema>,
      ) as Generator<InstagramSendMessage>
      break
    case stepTypes.enum.sendChannelPost:
      yield* convertFlowStepChannelPost(props)
      break
    default:
      throw new Error(`Unsupported Instagram flow step: ${step.stepType}`)
  }
}

export const sendFlowStep: MessageHandlers<InstagramAuthValue>["sendFlowStep"] =
  async (props: SendFlowStepProps<InstagramAuthValue>) => {
    const {
      ctx,
      data: { contact, sendFrom, commentAnchor },
    } = props
    const messageIds: string[] = []
    let sentCount = 0
    const rateUsageReadings: (RateUsage | undefined)[] = []
    try {
      // Resolved lazily (and at most once): an up-front resolve would throw
      // `instagram_response_window_expired` and kill a comment-anchored first
      // send, which is exempt from the 24-hour window (Meta's comment_id
      // recipient uses the 7-day comment window instead).
      let policy: InstagramMessagingPolicy | undefined
      const getPolicy = () =>
        (policy ??= resolveMessagingPolicy({ contact, sendFrom }))
      // Claimed by the first Instagram message yielded below, if an unspent
      // private comment anchor is present — a single flow step can yield more
      // than one message (e.g. text + attachments), so only the very first send
      // uses the comment_id-anchored API. Everything after it — in this step or
      // a later one, which arrives with `spent: true` — takes the normal path,
      // gated by the guard below.
      // A "public" anchor is never honored here — it's delivered via the
      // comment channel's sendComment, not this message channel's sendFlowStep
      // (see send-flow-step.ts). This check is defense-in-depth against a
      // public anchor ever reaching this handler by mistake.
      const isCommentPrivateRun = commentAnchor?.replyChannel === "private"
      let anchorCommentId =
        isCommentPrivateRun && !commentAnchor.spent
          ? commentAnchor.commentId
          : undefined
      for await (const instagramMessage of convertFlowStep(props)) {
        // The comment bought exactly one anchored DM and it is gone; a normal DM
        // only reaches the contact if they have messaged in the last 24h.
        if (isCommentPrivateRun && !anchorCommentId) {
          assertCommentPrivateReplyFollowUpDeliverable({
            commentId: commentAnchor.commentId,
            lastIncomingMessageAt: contact.lastIncomingMessageAt,
          })
        }
        const response: SentMessageResponse = anchorCommentId
          ? await sendPrivateReplyMessage(
              ctx.auth,
              anchorCommentId,
              instagramMessage,
            )
          : await sendMessageApi(
              ctx.auth,
              buildMessagePayload(contact, instagramMessage, getPolicy()),
            )
        anchorCommentId = undefined
        sentCount += 1
        rateUsageReadings.push(response.rateUsage)
        if (response.message_id) {
          messageIds.push(response.message_id)
        }
        logger.info(`Message sent for IGSID: ${contact.sourceId}`)
      }
    } catch (error) {
      logger.error(error, "An error occurred while sending the message")
      const channelError = mapToChannelError(error).setRateUsage(
        rateUsageFromError(error),
      )
      // The first anchored message is a private reply: the worker undoes its
      // marker only when the error proves nothing was accepted.
      throw toDeliveryError(channelError, {
        acceptedCount: sentCount,
        providerRejected: isGraphApiRejection(channelError),
      })
    }

    // Return the Send API message id(s) so the worker can persist messageIds[0]
    // as the Message row's sourceId (coexist echo dedup — see sendMessage).
    const rateUsage = worstRateUsage(rateUsageReadings)
    return {
      messageIds,
      sentCount,
      ...(rateUsage && { rateUsage }),
    }
  }
