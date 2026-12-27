import {
  cardLayouts,
  type SendAudioStepSchema,
  type SendCarouselStepSchema,
  type SendFileStepSchema,
  type SendImageStepSchema,
  type SendMessengerTemplateMessageStepSchema,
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
  COMMENT_PRIVATE_REPLY_SPENT_CODE,
  contentTypes,
  getCanonicalReplyPayload,
  isGraphApiRejection,
  MESSENGER_NATIVE_QUICK_REPLY,
  type MessageButtonTemplate,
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
import { ensureMessengerWhitelistedDomain } from "../../../apis/page"
import { mapToChannelError } from "../../../lib/error-mapper"
import { logger } from "../../../lib/logger"
import {
  type FacebookButton,
  type FacebookMessage,
  type FacebookMessageAttachmentPayload,
  type FacebookSendMessageRequest,
  MESSENGER_MESSAGE_METADATA,
  type MessengerAuthValue,
  type MessengerIntegrationDetail,
} from "../../../schema"
import { convertCanonicalQuickReplies } from "./canonical-quick-replies"
import { resolveMessengerPersonaId } from "./persona"
import { getAttachmentTemplate } from "./send-attachment"
import { toCallButton } from "./send-button"
import { convertFlowStepCarousel } from "./send-carousel"
import { convertFlowStepFile } from "./send-file"
import { convertFlowStepGif } from "./send-gif"
import { convertFlowStepMediaV2 } from "./send-media-v2"
import { buildMessengerTemplateSendRequest } from "./send-messenger-template"
import { convertFlowStepMultipleImages } from "./send-multiple-images"
import {
  buildOrderReceiptMessage,
  readOrderReceipt,
} from "./send-order-receipt"
import { convertFlowStepQuickReply } from "./send-quick-reply"
import { convertFlowStepText } from "./send-text"

type MessengerMessagingPolicy = {
  messagingType: "MESSAGE_TAG" | "RESPONSE"
  tag?: FacebookSendMessageRequest["tag"]
}

const MESSENGER_EXTENSION_DOMAIN_NOT_WHITELISTED_SUBCODE = 2_018_062
const ensuredMessengerExtensionDomains = new Set<string>()

const isMessengerExtensionDomainNotWhitelistedError = (error: unknown) =>
  mapToChannelError(error).subCode ===
  MESSENGER_EXTENSION_DOMAIN_NOT_WHITELISTED_SUBCODE

const getMessengerExtensionUrl = (
  payload: FacebookSendMessageRequest,
): string | undefined => {
  const attachmentPayload = payload.message?.attachment?.payload
  const button = attachmentPayload?.buttons?.find(
    (button) => button.messenger_extensions && button.url,
  )
  if (button?.url) {
    return button.url
  }

  for (const element of attachmentPayload?.elements ?? []) {
    const elementButton = element.buttons?.find(
      (button) => button.messenger_extensions && button.url,
    )
    if (elementButton?.url) {
      return elementButton.url
    }
  }
}

const ensureMessengerExtensionUrlDomain = async (
  ctx: SendFlowStepProps<MessengerAuthValue>["ctx"],
  url?: string,
) => {
  if (!url) {
    return
  }

  const domain = new URL(url).origin
  const cacheKey = `${ctx.auth.metadata.pageId}:${domain}`
  if (ensuredMessengerExtensionDomains.has(cacheKey)) {
    return
  }

  await ensureMessengerWhitelistedDomain({ ctx, appUrl: url })
  ensuredMessengerExtensionDomains.add(cacheKey)
}

const sendPageMessageWithMessengerExtensionWhitelistRetry = async (
  ctx: SendFlowStepProps<MessengerAuthValue>["ctx"],
  payload: FacebookSendMessageRequest,
) => {
  const messengerExtensionUrl = getMessengerExtensionUrl(payload)
  await ensureMessengerExtensionUrlDomain(ctx, messengerExtensionUrl)

  try {
    return await sendMessageApi(ctx.auth, payload)
  } catch (error) {
    if (!isMessengerExtensionDomainNotWhitelistedError(error)) {
      throw error
    }
    if (messengerExtensionUrl) {
      ensuredMessengerExtensionDomains.delete(
        `${ctx.auth.metadata.pageId}:${new URL(messengerExtensionUrl).origin}`,
      )
    }
    await ensureMessengerExtensionUrlDomain(ctx, messengerExtensionUrl)
    return await sendMessageApi(ctx.auth, payload)
  }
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
  stepTypes.enum.sendCard,
  stepTypes.enum.sendCarousel,
  stepTypes.enum.sendCollection,
  stepTypes.enum.sendMessengerTemplateMessage,
] as const satisfies readonly StepType[]

/**
 * A take-over / forced inbox reply carries `bypassThreadControlLock` in its
 * message metadata (set by the inbox composer when a human agent takes a thread
 * over from AI hand-over). Such a reply must always ride the HUMAN_AGENT tag.
 */
const isForcedHumanAgentSend = (message: {
  contentAttributes?: { [x: string]: unknown } | null
}): boolean => {
  const metadata = message.contentAttributes?.metadata
  return (
    typeof metadata === "object" &&
    metadata !== null &&
    "bypassThreadControlLock" in metadata &&
    (metadata as { bypassThreadControlLock?: unknown })
      .bypassThreadControlLock === true
  )
}

export const sendMessage: MessageHandlers<MessengerAuthValue>["sendMessage"] =
  async (props) => {
    const {
      ctx,
      data: { contact, message, quickReplies, sendFrom },
    } = props

    const messageIds: string[] = []
    let sentCount = 0
    const rateUsageReadings: (RateUsage | undefined)[] = []
    try {
      const policy = resolveMessagingPolicy({
        contact,
        sendFrom,
        forceHumanAgent: isForcedHumanAgentSend(message),
      })
      const facebookMessages = [...convertMessage(message)]
      const lastMessage = facebookMessages.at(-1)
      const nativeQuickReplies = (quickReplies ?? []).filter(
        (button) => button.buttonType !== "url",
      )
      if (lastMessage && nativeQuickReplies.length > 0) {
        lastMessage.quick_replies =
          convertCanonicalQuickReplies(nativeQuickReplies)
      }
      for (const facebookMessage of facebookMessages) {
        const payload = buildMessagePayload({
          contact,
          message: facebookMessage,
          ...policy,
          personaId: resolveMessengerPersonaId(
            ctx.integrationDetail as MessengerIntegrationDetail,
            contact,
          ),
        })
        const response =
          await sendPageMessageWithMessengerExtensionWhitelistRetry(
            ctx,
            payload,
          )
        sentCount += 1
        rateUsageReadings.push(response.rateUsage)
        if (response.message_id) {
          messageIds.push(response.message_id)
        }
        logger.info(`Message sent for PSID: ${contact.sourceId}`)
      }
    } catch (error) {
      logger.error(error, "An error occurred while sending the message")
      throw mapToChannelError(error).setRateUsage(rateUsageFromError(error))
    }

    // Return the Send API message id(s). The worker persists messageIds[0] as
    // the Message row's sourceId; without it the channel's message_echo webhook
    // (coexist) cannot dedup the echo against this row and inserts a duplicate.
    const rateUsage = worstRateUsage(rateUsageReadings)
    return {
      messageIds,
      sentCount,
      ...(rateUsage && { rateUsage }),
    }
  }

export const sendFlowStep: MessageHandlers<MessengerAuthValue>["sendFlowStep"] =
  async (props: SendFlowStepProps<MessengerAuthValue>) => {
    const {
      ctx,
      data: { contact, sendFrom, step, commentAnchor },
    } = props
    const messageIds: string[] = []
    let sentCount = 0
    const rateUsageReadings: (RateUsage | undefined)[] = []
    try {
      // Messenger utility templates must be sent as a complete Send API request
      // using message.template (name/language/components) — they cannot go through
      // the generic buildMessagePayload spread, which is for plain messages.
      // Known gap: a comment-anchored private reply whose first flow step is a
      // Messenger template is not covered — it falls back to the normal
      // (messaging-window-gated) send below, same as before this fix. The
      // guard makes that gap legible rather than silent: in a comment-triggered
      // private run the template can only land inside the contact's own 24-hour
      // window, so say so instead of letting Meta reject it.
      if (step.stepType === stepTypes.enum.sendMessengerTemplateMessage) {
        if (commentAnchor?.replyChannel === "private") {
          assertCommentPrivateReplyFollowUpDeliverable({
            commentId: commentAnchor.commentId,
            lastIncomingMessageAt: contact.lastIncomingMessageAt,
          })
        }
        const payload = buildMessengerTemplateSendRequest(
          props as SendFlowStepProps<
            MessengerAuthValue,
            SendMessengerTemplateMessageStepSchema
          >,
        )
        const response =
          await sendPageMessageWithMessengerExtensionWhitelistRetry(
            ctx,
            payload,
          )
        logger.info(`Messenger template sent for PSID: ${contact.sourceId}`)
        return {
          messageIds: response.message_id ? [response.message_id] : [],
          sentCount: 1,
          ...(response.rateUsage && { rateUsage: response.rateUsage }),
        }
      }

      const policy = resolveMessagingPolicy({ contact, sendFrom })
      // Claimed by the first Facebook message yielded below, if an unspent
      // private comment anchor is present — a single flow step can yield more
      // than one Facebook message (e.g. text + attachments), so only the very
      // first send uses the comment_id-anchored API. Everything after it — in
      // this step or a later one, which arrives with `spent: true` — takes the
      // normal path, gated by the guard below.
      // A "public" anchor is never honored here — it's delivered via the
      // comment channel's sendComment, not this message channel's
      // sendFlowStep (see send-flow-step.ts). This check is defense-in-depth
      // against a public anchor ever reaching this handler by mistake.
      const isCommentPrivateRun = commentAnchor?.replyChannel === "private"
      let anchorCommentId =
        isCommentPrivateRun && !commentAnchor.spent
          ? commentAnchor.commentId
          : undefined
      for await (const facebookMessage of convertFlowStep(props)) {
        // The comment bought exactly one anchored DM and it is gone; a normal
        // DM only reaches the contact if they have messaged in the last 24h.
        if (isCommentPrivateRun && !anchorCommentId) {
          assertCommentPrivateReplyFollowUpDeliverable({
            commentId: commentAnchor.commentId,
            lastIncomingMessageAt: contact.lastIncomingMessageAt,
          })
        }
        const personaId = resolveMessengerPersonaId(
          ctx.integrationDetail as MessengerIntegrationDetail,
          contact,
        )
        const response: SentMessageResponse = anchorCommentId
          ? await sendPrivateReplyMessage(
              ctx.auth,
              anchorCommentId,
              facebookMessage,
              personaId,
            )
          : await sendPageMessageWithMessengerExtensionWhitelistRetry(
              ctx,
              buildMessagePayload({
                contact,
                message: facebookMessage,
                ...policy,
                personaId,
              }),
            )
        anchorCommentId = undefined
        sentCount += 1
        rateUsageReadings.push(response.rateUsage)
        if (response.message_id) {
          messageIds.push(response.message_id)
        }
        logger.info(`Message sent for PSID: ${contact.sourceId}`)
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
        // The template branch asserts before any provider call; with nothing
        // accepted yet that refusal proves the DM never left.
        providerRejected:
          isGraphApiRejection(channelError) ||
          channelError.code === COMMENT_PRIVATE_REPLY_SPENT_CODE,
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

export function* convertMessage(
  message: OutgoingMessage,
): Generator<FacebookMessage> {
  // An order confirmation goes as Messenger's own receipt card; its text is
  // the inbox copy and the fallback of a malformed receipt.
  const receipt = readOrderReceipt(message)
  if (receipt) {
    yield buildOrderReceiptMessage(receipt)
    return
  }
  if (message.contentType === contentTypes.enum.text) {
    const templateButtons = getMessageTemplateButtons(message)
    if (message.text && templateButtons.length > 0) {
      yield {
        attachment: {
          type: "template",
          payload: {
            template_type: "button",
            text: message.text,
            buttons: templateButtons,
          },
        },
      }
    } else if (message.text) {
      yield {
        text: message.text,
      }
    }
    // Multiple images in one outgoing message batch into a single Send API
    // call via `attachments[]` (Meta's "sending_multiple_attachments" form —
    // same mechanism the sendMultipleImages flow step uses), instead of one
    // Send API message per image; every other attachment type still sends as
    // its own message, since Meta has no equivalent batching for them.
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

/**
 * Buttons Messenger can only render inside a button template. Postback-only
 * buttons are sent as quick replies elsewhere, so they need no template.
 */
const NATIVE_TEMPLATE_BUTTON_TYPES: ReadonlySet<
  MessageButtonTemplate["buttonType"]
> = new Set(["url", "phoneNumber"])

const getMessageTemplateButtons = (
  message: OutgoingMessage,
): FacebookButton[] => {
  const attrs = message.contentAttributes
  if (!(attrs && typeof attrs === "object")) {
    return []
  }
  const record = attrs as {
    type?: unknown
    payload?: { templateType?: unknown; buttons?: unknown }
  }
  if (
    record.type !== "template" ||
    record.payload?.templateType !== "button" ||
    !Array.isArray(record.payload.buttons)
  ) {
    return []
  }

  const buttons = record.payload.buttons.filter(isMessageButtonTemplate)
  if (
    !buttons.some((button) =>
      NATIVE_TEMPLATE_BUTTON_TYPES.has(button.buttonType),
    )
  ) {
    return []
  }

  return buttons
    .map(toFacebookButton)
    .filter((button): button is FacebookButton => Boolean(button))
}

const isMessageButtonTemplate = (
  value: unknown,
): value is MessageButtonTemplate => {
  if (!(value && typeof value === "object")) {
    return false
  }
  const button = value as Partial<MessageButtonTemplate>
  if (!(typeof button.id === "string" && typeof button.label === "string")) {
    return false
  }
  if (button.buttonType === "url") {
    return typeof button.url === "string"
  }
  if (button.buttonType === "phoneNumber") {
    return (
      typeof button.phoneNumber === "string" &&
      typeof button.postback === "string"
    )
  }
  if (
    !(button.buttonType === "postback" && typeof button.postback === "string")
  ) {
    return false
  }
  return !isMessengerNativeQuickReply(button as MessageButtonTemplate)
}

const messengerNativeQuickReplyPayloads = new Set<string>(
  Object.values(MESSENGER_NATIVE_QUICK_REPLY),
)

const isMessengerNativeQuickReply = (button: MessageButtonTemplate): boolean =>
  messengerNativeQuickReplyPayloads.has(getCanonicalReplyPayload(button))

const toFacebookButton = (
  button: MessageButtonTemplate,
): FacebookButton | null => {
  if (button.buttonType === "url") {
    return {
      type: "web_url",
      title: button.label,
      url: button.url,
      ...(button.messengerExtensions
        ? {
            messenger_extensions: true,
            webview_height_ratio: "full" as const,
          }
        : {}),
    }
  }
  if (button.buttonType === "phoneNumber") {
    return toCallButton(button.label, button.phoneNumber)
  }
  return {
    type: "postback",
    title: button.label,
    payload: button.postback,
  }
}

export const buildMessagePayload = (props: {
  contact: OutgoingContact
  message: FacebookMessageAttachmentPayload | FacebookMessage
  messagingType?: "MESSAGE_TAG" | "RESPONSE"
  tag?: FacebookSendMessageRequest["tag"]
  personaId?: string
}): FacebookSendMessageRequest => {
  const { contact, message, messagingType = "RESPONSE", personaId, tag } = props

  return {
    recipient: { id: contact.sourceId },
    message: {
      ...message,
      metadata: MESSENGER_MESSAGE_METADATA,
    },
    messaging_type: messagingType,
    tag,
    persona_id: personaId,
  }
}

export function resolveMessagingPolicy(props: {
  contact: OutgoingContact
  now?: Date | number
  sendFrom?: SendFrom
  /**
   * A take-over / forced reply (the standby send gate was bypassed): always
   * tag HUMAN_AGENT — a human agent is stepping in, so the tag is used even
   * inside the 24h window, never gated on elapsed time (still bounded by Meta's
   * 7-day human-agent limit).
   */
  forceHumanAgent?: boolean
}): MessengerMessagingPolicy {
  const { contact, sendFrom, forceHumanAgent } = props

  if (!isManualSend(sendFrom)) {
    return { messagingType: "RESPONSE" }
  }

  const { state } = resolveMessagingWindow({
    channel: "messenger",
    isDirect: true,
    lastIncomingMessageAt: contact.lastIncomingMessageAt,
    now: props.now,
  })

  if (state === "humanAgent" || (state === "open" && forceHumanAgent)) {
    // A take-over reply is always HUMAN_AGENT; a normal inbox reply only needs
    // the tag once it is past the 24h standard window.
    return { messagingType: "MESSAGE_TAG", tag: "HUMAN_AGENT" }
  }
  if (state !== "closed") {
    return { messagingType: "RESPONSE" }
  }

  throw new ChannelError(
    "Cannot send a Messenger inbox message more than 7 days after the last incoming message",
    ChannelErrorCategory.PAYLOAD_INVALID,
    { code: "messenger_human_agent_window_expired" },
  )
}

async function* convertFlowStep(
  props: SendFlowStepProps<MessengerAuthValue>,
): AsyncGenerator<FacebookMessageAttachmentPayload | FacebookMessage> {
  const {
    data: { step },
  } = props

  switch (step.stepType) {
    case stepTypes.enum.sendText:
      yield* convertFlowStepText(
        props as SendFlowStepProps<MessengerAuthValue, SendTextStepSchema>,
      ) as Generator<FacebookMessageAttachmentPayload | FacebookMessage>
      break
    case stepTypes.enum.sendImage:
    case stepTypes.enum.sendVideo:
      await (yield* convertFlowStepMediaV2(
        props as SendFlowStepProps<
          MessengerAuthValue,
          SendImageStepSchema | SendVideoStepSchema
        >,
      ))
      break
    case stepTypes.enum.sendMultipleImages:
      yield* convertFlowStepMultipleImages(
        props as SendFlowStepProps<
          MessengerAuthValue,
          SendMultipleImagesStepSchema
        >,
      )
      break
    case stepTypes.enum.sendAudio:
    case stepTypes.enum.sendFile:
      await (yield* convertFlowStepFile(
        props as SendFlowStepProps<
          MessengerAuthValue,
          SendAudioStepSchema | SendFileStepSchema
        >,
      ))
      break
    case stepTypes.enum.sendGif:
      yield* convertFlowStepGif(
        step.url,
        props.data.quickReplies ?? [],
      ) as Generator<FacebookMessage>
      break
    case stepTypes.enum.sendQuickReply:
      yield* convertFlowStepQuickReply(
        props as SendFlowStepProps<
          MessengerAuthValue,
          SendQuickReplyStepSchema
        >,
      ) as Generator<FacebookMessage>
      break
    case stepTypes.enum.sendCard: {
      const carouselStep: SendCarouselStepSchema = {
        cards: [step],
        id: step.id,
        layout: cardLayouts.enum.horizontal,
        stepType: stepTypes.enum.sendCarousel,
      }
      yield* convertFlowStepCarousel({
        ...props,
        data: { ...props.data, step: carouselStep },
      }) as Generator<FacebookMessage>
      break
    }
    case stepTypes.enum.sendCarousel:
      yield* convertFlowStepCarousel(
        props as SendFlowStepProps<MessengerAuthValue, SendCarouselStepSchema>,
      ) as Generator<FacebookMessage>
      break
    // The sender resolved the collection to its product cards; one that
    // resolved to none was never sent.
    case stepTypes.enum.sendCollection: {
      const cards = "cards" in step ? step.cards : []
      if (cards.length === 0) {
        break
      }
      const carouselStep: SendCarouselStepSchema = {
        cards,
        id: step.id,
        layout: cardLayouts.enum.horizontal,
        stepType: stepTypes.enum.sendCarousel,
      }
      yield* convertFlowStepCarousel({
        ...props,
        data: { ...props.data, step: carouselStep },
      }) as Generator<FacebookMessage>
      break
    }
    default:
      throw new Error(`Unsupported Messenger flow step: ${step.stepType}`)
  }
}
