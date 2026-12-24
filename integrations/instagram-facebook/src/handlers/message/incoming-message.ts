import { normalizeMetaAdReferral } from "@chatbotx.io/business/referral"
import {
  type Context,
  contentTypes,
  type IncomingAttachment,
  type IncomingContact,
  type IncomingMessage,
  isDeferrableAttachmentType,
  type MessageHandlers,
  type MessageReferral,
  messageTypes,
  type ReceivedMessageResult,
  toPendingIncomingAttachment,
} from "@chatbotx.io/sdk"
import { isLiveMediaDeferrableUrl } from "@chatbotx.io/utils/live-media"
import { metaTimestampToDate } from "@chatbotx.io/utils/meta-timestamp"
import { getMessageAttachmentEntity } from "../../apis/attachment"
import { InstagramException } from "../../exception"
import { logger } from "../../lib/logger"
import {
  type InstagramAuthValue,
  type InstagramMessage,
  type InstagramMessagingEvent,
  instagramWebhookEventSchema,
} from "../../schema"

// A lazy channel keeps the provider's CDN URL and stores the bytes on first
// use; anything else (a sticker/GIF host, a share, a template) is downloaded
// now, exactly as before.
const toIncomingAttachment = (
  ctx: Context<InstagramAuthValue>,
  attachment: Parameters<typeof getMessageAttachmentEntity>[0]["attachment"],
): Promise<IncomingAttachment | undefined> => {
  const url = attachment.payload.url
  const pending =
    url &&
    isDeferrableAttachmentType(attachment.type) &&
    isLiveMediaDeferrableUrl("instagram", url)
      ? toPendingIncomingAttachment({ url, type: attachment.type })
      : null
  if (pending) {
    return Promise.resolve(pending)
  }
  return getMessageAttachmentEntity({ ctx, attachment })
}

const getMessageAttachments = async (
  ctx: Context<InstagramAuthValue>,
  message: InstagramMessage,
): Promise<IncomingAttachment[]> => {
  if (!message.attachments) {
    return []
  }

  try {
    const attachmentPromises = message.attachments
      .filter((attachment) => attachment.payload.url)
      .map((attachment) =>
        toIncomingAttachment(ctx, attachment).catch((error) => {
          logger.error("Error processing attachment", error)
          return null
        }),
      )

    const attachmentResults = await Promise.allSettled(attachmentPromises)
    return attachmentResults
      .filter(
        (result): result is PromiseFulfilledResult<IncomingAttachment> =>
          result.status === "fulfilled" && result.value !== null,
      )
      .map((result) => result.value)
  } catch (error) {
    logger.error(error, "Error getting message attachments")
    return []
  }
}

export const receiveMessage: MessageHandlers<InstagramAuthValue>["receiveMessage"] =
  async ({ ctx, data }) => {
    const validatedData = instagramWebhookEventSchema.parse(data.payload)

    const entry = validatedData.entry[0]

    if (!entry.messaging?.[0]) {
      throw new InstagramException("No messaging found")
    }

    const messaging = entry.messaging[0]
    if (!(messaging.message || messaging.postback || messaging.referral)) {
      throw new InstagramException("No message found")
    }

    return await getMessageEntity(ctx, messaging)
  }

/** A `story_mention` attachment means the contact tagged the account in their story. */
export const hasStoryMention = (message: InstagramMessage): boolean =>
  message.attachments?.some(
    (attachment) => attachment.type === "story_mention",
  ) ?? false

/** An `ig_reel` / `reel` attachment means the contact shared a reel. */
export const hasReelShare = (message: InstagramMessage): boolean =>
  message.attachments?.some(
    (attachment) => attachment.type === "ig_reel" || attachment.type === "reel",
  ) ?? false

/** A shared location arrives with no url, so it yields no attachment and no text. */
const hasLocationShare = (message: InstagramMessage): boolean =>
  message.attachments?.some((attachment) => attachment.type === "location") ??
  false

const getMessageEntity = async (
  ctx: Context<InstagramAuthValue>,
  messaging: InstagramMessagingEvent,
): Promise<ReceivedMessageResult> => {
  let message: IncomingMessage | null = null
  let postbackAction: string | null = null
  let quickReplyAction: string | null = null
  let ref: string | null = null
  let referralSource: string | null = null
  let referral: MessageReferral | null = null

  const contactSourceId =
    messaging.sender.id === ctx.auth.metadata.igId
      ? messaging.recipient.id
      : messaging.sender.id
  const contact: IncomingContact = {
    sourceId: contactSourceId,
  }

  if (messaging.message) {
    const storyReply = messaging.message.reply_to?.story
    let contentAttributes: Record<string, unknown> | undefined
    if (storyReply) {
      contentAttributes = { type: "story_reply", story: storyReply }
    } else if (hasStoryMention(messaging.message)) {
      contentAttributes = { type: "story_mention" }
    } else if (hasReelShare(messaging.message)) {
      contentAttributes = { type: "reel_share" }
    } else if (hasLocationShare(messaging.message)) {
      contentAttributes = {
        type: "unsupported_content",
        channelContentType: "location",
      }
    }
    message = {
      sourceId: messaging.message.mid,
      messageType:
        messaging.sender.id === ctx.auth.metadata.igId
          ? messageTypes.enum.outgoing
          : messageTypes.enum.incoming,
      text: messaging.message.text,
      contentType: contentTypes.enum.text,
      contentAttributes,
      attachments: await getMessageAttachments(ctx, messaging.message),
    }
    quickReplyAction = messaging.message.quick_reply?.payload ?? null
  }

  if (messaging.postback) {
    message = {
      sourceId: messaging.postback.mid,
      messageType: messageTypes.enum.incoming,
      text: messaging.postback.title,
      contentType: contentTypes.enum.text,
    }
    postbackAction = messaging.postback.payload
  }

  // Meta delivers the SAME ad referral through three different slots depending
  // on the thread's state, and only ever one of them per event:
  //   - `messaging.referral`          -> `messaging_referral`, existing thread
  //   - `messaging.message.referral`  -> `messages`, NEW thread opened by a CTD
  //                                      ad where the user sends a message
  //                                      straight away (the common CTD case)
  //   - `messaging.postback.referral` -> NEW thread opened via an icebreaker
  // Resolving all three in one place (rather than assigning at each parse site)
  // keeps the precedence explicit: an explicit referral event outranks one that
  // merely rode along with a message or a postback.
  // Order matters only for a payload carrying more than one of them, which
  // Meta does not send — but it is pinned deliberately rather than left to
  // chance: `postback.referral` stays ahead of `message.referral` so this
  // change adds the missing slot WITHOUT altering what an existing
  // postback-carrying payload resolves to.
  const rawReferral =
    messaging.referral ??
    messaging.postback?.referral ??
    messaging.message?.referral

  if (rawReferral) {
    ref = rawReferral.ref ?? null
    referralSource = rawReferral.source
    referral = normalizeMetaAdReferral(rawReferral)
  }

  return {
    message,
    postbackAction,
    quickReplyAction,
    ref,
    referralSource,
    referral,
    occurredAt: metaTimestampToDate(messaging.timestamp),
    contact,
  }
}
