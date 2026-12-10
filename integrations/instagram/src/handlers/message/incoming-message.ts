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
    // Instagram/Messenger can send the same sticker/attachment twice in one
    // message's attachments array (same payload.url repeated) — dedupe
    // before downloading, otherwise it gets uploaded and stored twice.
    const seenUrls = new Set<string>()
    const uniqueAttachments = message.attachments.filter((attachment) => {
      const url = attachment.payload.url
      if (!url || seenUrls.has(url)) {
        return false
      }
      seenUrls.add(url)
      return true
    })

    const attachmentPromises = uniqueAttachments.map((attachment) =>
      toIncomingAttachment(ctx, attachment).catch((error) => {
        logger.error("Error processing attachment", error)
        return null
      }),
    )

    const attachmentResults = await Promise.allSettled(attachmentPromises)
    return attachmentResults
      .filter(
        (result): result is PromiseFulfilledResult<IncomingAttachment> =>
          result.status === "fulfilled" && result.value != null,
      )
      .map((result) => result.value)
  } catch (error) {
    logger.error(error, "Error getting message attachments")
    return []
  }
}

const getMessageLocation = (message: InstagramMessage) => {
  const location = message.attachments?.find(
    (attachment) => attachment.type === "location",
  )
  const coordinates = location?.payload.coordinates
  const latitude = coordinates?.latitude ?? coordinates?.lat
  const longitude = coordinates?.longitude ?? coordinates?.long
  if (latitude == null || longitude == null) {
    return null
  }
  return {
    latitude: String(latitude),
    longitude: String(longitude),
  }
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

const getMessageContentAttributes = (
  message: InstagramMessage,
): Record<string, unknown> | undefined => {
  const location = getMessageLocation(message)
  if (location) {
    return location
  }
  const storyReply = message.reply_to?.story
  if (storyReply) {
    return { type: "story_reply", story: storyReply }
  }
  if (hasStoryMention(message)) {
    return { type: "story_mention" }
  }
  return hasReelShare(message) ? { type: "reel_share" } : undefined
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
  let buttonTitle: string | null = null

  const contactSourceId =
    messaging.sender.id === ctx.auth.metadata.igId
      ? messaging.recipient.id
      : messaging.sender.id
  const contact: IncomingContact = {
    sourceId: contactSourceId,
  }

  if (messaging.message) {
    const location = getMessageLocation(messaging.message)
    message = {
      sourceId: messaging.message.mid,
      messageType:
        messaging.sender.id === ctx.auth.metadata.igId
          ? messageTypes.enum.outgoing
          : messageTypes.enum.incoming,
      text: messaging.message.text,
      contentType: location
        ? contentTypes.enum.location
        : contentTypes.enum.text,
      contentAttributes: getMessageContentAttributes(messaging.message),
      attachments: await getMessageAttachments(ctx, messaging.message),
    }
    quickReplyAction = messaging.message.quick_reply?.payload ?? null
    buttonTitle = messaging.message.quick_reply?.title ?? null
  }

  if (messaging.postback) {
    message = {
      sourceId: messaging.postback.mid,
      messageType: messageTypes.enum.incoming,
      text: messaging.postback.title,
      contentType: contentTypes.enum.text,
    }
    postbackAction = messaging.postback.payload
    buttonTitle = messaging.postback.title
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
    buttonTitle,
    contact,
  }
}
