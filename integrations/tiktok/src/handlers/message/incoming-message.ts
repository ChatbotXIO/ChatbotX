import {
  contentTypes,
  type IncomingContact,
  type IncomingMessage,
  type MessageHandlers,
  type MessageSharedPostEntity,
  messageTypes,
} from "@chatbotx.io/sdk"
import { TiktokException } from "../../exception"
import { toTiktokFollowSnapshot } from "../../lib/follow-snapshot"
import { logger } from "../../lib/logger"
import type { TiktokAuthValue, TiktokDmMessageContent } from "../../schema"
import {
  parseTiktokReferralContent,
  TIKTOK_ECHO_EVENT,
  TIKTOK_REFERRAL_EVENT,
  tiktokDmMessageContentSchema,
  tiktokWebhookEventSchema,
} from "../../schema"
import { toTiktokReferral, toTiktokReferralDelivery } from "./referral"

/**
 * A shared post, rendered as its link.
 *
 * The link is TikTok's own `embed_url`, used verbatim. The webhook carries no
 * author handle, so the canonical `tiktok.com/@<user>/video/<id>` form cannot be
 * built without inventing one — and `tiktok.com/video/<id>` (no handle) is a
 * hard 404. A player URL that works beats a pretty URL that does not.
 *
 * Returns `undefined` when TikTok sent no `share_post` object, so the caller
 * keeps its existing behaviour rather than emitting a half-built entity.
 */
const resolveSharedPost = (
  content: TiktokDmMessageContent,
): { text: string; contentAttributes: MessageSharedPostEntity } | undefined => {
  const sharedPost = content.share_post
  if (!sharedPost) {
    return
  }
  return {
    text: sharedPost.embed_url ?? sharedPost.video_id,
    contentAttributes: {
      type: "shared_post",
      sharedPost: {
        postId: sharedPost.video_id,
        url: sharedPost.embed_url,
      },
    },
  }
}

function detectImageMimeType(url: string): string {
  const ext = url.split("?")[0]?.split(".").pop()?.toLowerCase()
  const mimeMap: Record<string, string> = {
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
  }
  return (ext && mimeMap[ext]) ?? "image/jpeg"
}

export const receiveMessage: MessageHandlers<TiktokAuthValue>["receiveMessage"] =
  // biome-ignore lint/suspicious/useAwait: MessageHandlers interface requires async
  async ({ ctx: _ctx, data }) => {
    const event = tiktokWebhookEventSchema.parse(data.payload)

    // A user entered the DM from an ad or a TikTok.me link: a referral-only
    // delivery. The webhook only queues one it could read (see
    // `handleReferralEvent`), so a failure here is a payload that changed
    // between the two reads, never a normal outcome.
    if (event.event === TIKTOK_REFERRAL_EVENT) {
      const content = parseTiktokReferralContent(event.content)
      const referral = content ? toTiktokReferral(content.referral) : null
      if (!(content && referral)) {
        throw new TiktokException("Unrecognized referral content format")
      }
      return toTiktokReferralDelivery(event, content, referral)
    }

    let contentData: unknown
    try {
      contentData = JSON.parse(event.content)
    } catch (err) {
      throw new TiktokException(
        `Failed to parse message content: ${err instanceof Error ? err.message : String(err)}`,
      )
    }

    const messageContent = tiktokDmMessageContentSchema.safeParse(contentData)
    if (!messageContent.success) {
      throw new TiktokException("Unrecognized message content format")
    }

    const content = messageContent.data

    // im_send_msg is an echo: the business sent this message via API
    const isEcho = event.event === TIKTOK_ECHO_EVENT

    const sharedPost =
      content.type === "share_post" ? resolveSharedPost(content) : undefined

    const text = content.type === "text" ? content.text?.body : sharedPost?.text
    const attachments =
      content.type === "image" && content.media_url
        ? [
            {
              sourceId: content.message_id ?? String(event.create_time),
              fileType: "image" as const,
              mimeType: detectImageMimeType(content.media_url),
              originPath: content.media_url,
              size: 0,
              url: content.media_url,
            },
          ]
        : []

    // A content type this handler cannot render still produces a message row:
    // dropping it would hide from the agent that the contact wrote at all.
    // TikTok sends a GIF or voice message as `type: "other"` with nothing in
    // it — no text, no media, no id any endpoint accepts — so the row is marked
    // and the inbox shows "view it in the TikTok app" instead of an empty
    // bubble. The shape, not a list of known types, decides it, so a type
    // TikTok adds later is caught the same way.
    const isUnsupportedContent = !(text || attachments.length)
    if (isUnsupportedContent) {
      logger.warn(
        { contentType: content.type, messageId: content.message_id },
        "TikTok DM carried no displayable content — stored as unsupported",
      )
    }

    const incomingMessage: IncomingMessage = {
      sourceId: content.message_id ?? String(event.create_time),
      messageType: isEcho
        ? messageTypes.enum.outgoing
        : messageTypes.enum.incoming,
      text,
      contentType: contentTypes.enum.text,
      contentAttributes: isUnsupportedContent
        ? {
            type: "unsupported_content",
            channelContentType: content.type,
          }
        : sharedPost?.contentAttributes,
      attachments,
    }

    // For echo (outgoing) messages, the business is from_user so the customer is
    // to_user. `content.unique_identifier` is the same globally unique user id
    // the `comment.update` webhook carries — which is what makes a commenter and
    // a DM sender resolve to ONE contact — but it is deliberately not read here:
    // on an echo the roles reverse and TikTok does not document whose id it then
    // holds, so reading it would risk keying the contact to the business itself.
    // `from_user`/`to_user` say which side is which; this stays the only source.
    const customerOpenId = isEcho
      ? (content.to_user?.id ?? content.to ?? content.from_user.id)
      : content.from_user.id

    const contact: IncomingContact = {
      sourceId: customerOpenId,
      // TikTok's conversation_id addresses the DM at send time, but it must not
      // key the conversation row: `Conversation.sourceId` is reserved for comment
      // threads (the video id), and a contact can have both.
      channelConversationId: content.conversation_id,
      firstName: isEcho
        ? (content.to ?? content.to_user?.id ?? content.from_user.id)
        : (content.from ?? content.from_user.id),
      lastName: "",
      // An echo is the business writing: `is_follower` is only read inbound.
      profileSnapshot: isEcho
        ? undefined
        : toTiktokFollowSnapshot(
            content.is_follower,
            content.timestamp ?? event.create_time * 1000,
          ),
    }

    return {
      message: incomingMessage,
      contact,
      postbackAction:
        content.reply_source_payload?.reply_source_unique_id &&
        !content.reply_source_payload.reply_source_unique_id.startsWith("http")
          ? content.reply_source_payload.reply_source_unique_id
          : null,
      quickReplyAction: null,
      ref: null,
    }
  }
