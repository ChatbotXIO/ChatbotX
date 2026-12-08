import type {
  ChannelPostLiveState,
  Context,
  IncomingAttachment,
} from "@chatbotx.io/sdk"
import { formatMetaMessageText } from "@chatbotx.io/utils/meta-text-formatting"
import { usagePauseMs } from "@chatbotx.io/utils/meta-usage"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { facebookGraphClient } from "../lib/http-client"
import { logger } from "../lib/logger"
import {
  type FacebookMessage,
  type FacebookMessageAttachmentPayload,
  type FacebookSendMessageResponse,
  MESSENGER_MESSAGE_METADATA,
  type MessengerAuthValue,
} from "../schema"
import { getMessageAttachmentEntity } from "./attachment"

export const replyToComment = (
  auth: MessengerAuthValue,
  commentId: string,
  message: string | null,
  attachmentUrl?: string,
): Promise<{ id: string }> => {
  const { version = DEFAULT_API_VERSION } = auth
  const endpoint = `${version}/${commentId}/comments`

  const body: Record<string, string> = {}
  if (message) {
    body.message = message
  }
  if (attachmentUrl) {
    body.attachment_url = attachmentUrl
  }

  return rescue(endpoint, () =>
    facebookGraphClient.post<{ id: string }>(endpoint, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      json: body,
      retry: 0,
    }),
  )
}

export const editComment = (
  auth: MessengerAuthValue,
  commentId: string,
  message: string,
  attachmentUrl?: string,
): Promise<{ success: boolean }> => {
  const { version = DEFAULT_API_VERSION } = auth
  const endpoint = `${version}/${commentId}`

  return rescue(endpoint, () =>
    facebookGraphClient.post<{ success: boolean }>(endpoint, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      json: attachmentUrl
        ? { message, attachment_url: attachmentUrl }
        : { message },
    }),
  )
}

/**
 * Deletes a comment on Facebook. Facebook cascades the deletion to all of the
 * comment's replies (child comments), so callers only need to delete the parent.
 */
export const deleteComment = (
  auth: MessengerAuthValue,
  commentId: string,
): Promise<{ success: boolean }> => {
  const { version = DEFAULT_API_VERSION } = auth
  const endpoint = `${version}/${commentId}`

  return rescue(endpoint, () =>
    facebookGraphClient.delete<{ success: boolean }>(endpoint, {
      headers: {
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
    }),
  )
}

/**
 * Likes or unlikes a comment on Facebook.
 * liked=true  → POST  /{commentId}/likes
 * liked=false → DELETE /{commentId}/likes
 */
export const likeComment = (
  auth: MessengerAuthValue,
  commentId: string,
  liked: boolean,
): Promise<{ success: boolean }> => {
  const { version = DEFAULT_API_VERSION } = auth
  const endpoint = `${version}/${commentId}/likes`

  return rescue(endpoint, () =>
    liked
      ? facebookGraphClient.post<{ success: boolean }>(endpoint, {
          headers: {
            Authorization: `Bearer ${auth.tokens.accessToken}`,
          },
        })
      : facebookGraphClient.delete<{ success: boolean }>(endpoint, {
          headers: {
            Authorization: `Bearer ${auth.tokens.accessToken}`,
          },
        }),
  )
}

/**
 * Sends a private reply anchored to a comment (Facebook's comment_id-anchored
 * Send API, which bypasses the normal messaging-window requirement) with an
 * arbitrary message payload (text, image, attachment, quick replies, …) —
 * used by flow-based private replies to deliver the *first* outgoing message
 * of the run. `FacebookSendMessageRequest["recipient"]` has no `comment_id`
 * variant, so this posts a raw payload rather than reusing `sendMessage`.
 *
 * Stamps `message.metadata` like every other Messenger send path so the
 * message_echo webhook (`handlers/webhook.ts`) recognizes and skips our own
 * echo instead of re-ingesting it as an incoming message.
 */
export const sendPrivateReplyMessage = (
  auth: MessengerAuthValue,
  commentId: string,
  message: FacebookMessage | FacebookMessageAttachmentPayload,
  personaId?: string,
): Promise<FacebookSendMessageResponse> => {
  const { version = DEFAULT_API_VERSION } = auth
  const pageId = auth.metadata.pageId
  const endpoint = `${version}/${pageId}/messages`

  return rescue(endpoint, () =>
    facebookGraphClient.post<FacebookSendMessageResponse>(endpoint, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      json: {
        recipient: { comment_id: commentId },
        message: {
          ...formatMetaMessageText(message),
          metadata: MESSENGER_MESSAGE_METADATA,
        },
        persona_id: personaId,
      },
      retry: 0,
    }),
  )
}

export const sendPrivateReply = (
  auth: MessengerAuthValue,
  commentId: string,
  message: string,
): Promise<FacebookSendMessageResponse> =>
  sendPrivateReplyMessage(auth, commentId, { text: message })

/**
 * Fetches the attachment type of a comment (e.g. "photo", "video_inline",
 * "share", "animated_image_share"), or null if the comment has no attachment.
 */
export const getCommentAttachmentType = (props: {
  ctx: Context<MessengerAuthValue>
  input: { commentId: string }
}): Promise<string | null> => {
  const { ctx, input } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const endpoint = `${version}/${input.commentId}`

  return rescue(endpoint, async () => {
    const res = await facebookGraphClient.get<{
      attachment?: { type?: string }
    }>(endpoint, {
      headers: {
        Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
      },
      searchParams: {
        fields: "attachment",
      },
    })
    return res.attachment?.type ?? null
  })
}

/**
 * Fetches the profiles tagged inside a comment's text.
 *
 * Only used as a fallback: the `feed` webhook already carries `message_tags`
 * when a comment tags someone, so this costs a Graph call only when the
 * webhook omitted the key. Returns `[]` — never null — because an untagged
 * comment and a comment whose tags we failed to read must not be told apart by
 * the caller; a failed read is surfaced by `rescue` throwing instead.
 */
export const getCommentMessageTags = (props: {
  ctx: Context<MessengerAuthValue>
  input: { commentId: string }
}): Promise<{ id: string; name?: string }[]> => {
  const { ctx, input } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const endpoint = `${version}/${input.commentId}`

  return rescue(endpoint, async () => {
    const res = await facebookGraphClient.get<{
      message_tags?: { id?: string; name?: string }[]
    }>(endpoint, {
      headers: {
        Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
      },
      searchParams: {
        fields: "message_tags",
      },
    })
    return (res.message_tags ?? []).flatMap(({ id, name }) =>
      id ? [{ id, name }] : [],
    )
  })
}

type CommentAttachmentResponse = {
  type?: string
  url?: string
  unshimmed_url?: string
  target?: { url?: string }
  media?: { image?: { src?: string }; source?: string }
}

// `unshimmed_url` is not a default subfield, so the attachment fields are
// listed explicitly.
const COMMENT_ATTACHMENT_FIELDS =
  "attachment{type,url,unshimmed_url,target,media}"

/**
 * "Time the comment was made on a live video" — present only on a comment
 * written on a live broadcast, which is how a Facebook Live comment is told
 * apart: the `feed` webhook delivers it as an ordinary `item: "comment"`.
 */
const COMMENT_LIVE_FIELD = "live_broadcast_timestamp"

/**
 * The broadcast state a video's `live_status` names: `LIVE` is on the air and
 * `LIVE_STOPPED` is over. A reel or an uploaded video carries no live status.
 * UNVERIFIED: the Video reference does not list the values; the two names come
 * from observed behaviour.
 */
const LIVE_STATE_BY_VIDEO_STATUS: Record<string, ChannelPostLiveState> = {
  LIVE: "live",
  LIVE_STOPPED: "ended",
}

/**
 * Whether the broadcast timestamp marks a live comment. Facebook can send the
 * field on a comment that was never live — a reel comment arrives with it —
 * so presence alone is not a signal: only a positive timestamp is.
 */
function hasLiveBroadcastTimestamp(timestamp: number | null | undefined) {
  return typeof timestamp === "number" && timestamp > 0
}

/**
 * Confirms a timestamped comment sits on a live video, so a reel or uploaded
 * video comment is never answered as live, and reports the broadcast's state
 * from the same read. Only runs when the timestamp already says live, so
 * ordinary comments pay no extra Graph call. `null` means not a live video;
 * when Facebook names no video, or the lookup fails, the timestamp stands and
 * the state is `unknown`.
 */
async function liveStateOfComment(
  ctx: Context<MessengerAuthValue>,
  commentId: string,
): Promise<ChannelPostLiveState | null> {
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const endpoint = `${version}/${commentId}`
  try {
    const res = await rescue(endpoint, () =>
      facebookGraphClient.get<{ object?: { live_status?: string } }>(endpoint, {
        headers: {
          Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
        },
        searchParams: { fields: "object{live_status}" },
      }),
    )
    if (!res.object) {
      return "unknown"
    }
    return LIVE_STATE_BY_VIDEO_STATUS[res.object.live_status ?? ""] ?? null
  } catch (error) {
    logger.warn(
      { err: error, commentId },
      "Failed to confirm the comment's live video, trusting its broadcast timestamp",
    )
    return "unknown"
  }
}

export type CommentAttachmentLookup = {
  type: string | null
  attachment?: IncomingAttachment
  /** The comment was made on a live broadcast. */
  isLive: boolean
  /**
   * The broadcast's state as the same read reported it; `null` when the comment
   * is not a live comment, `unknown` when the read could not say.
   */
  liveState: ChannelPostLiveState | null
}

function toHttpsUrl(link: string | undefined): string | null {
  if (!link) {
    return null
  }
  try {
    const url = new URL(link)
    return url.protocol === "https:" ? url.toString() : null
  } catch {
    return null
  }
}

/**
 * Facebook wraps an outbound link as `https://l.facebook.com/l.php?u=<url>`.
 * Returns the wrapped https URL, or null when the link is not wrapped.
 */
export function unwrapFacebookRedirectUrl(
  link: string | undefined,
): string | null {
  if (!link) {
    return null
  }
  try {
    const url = new URL(link)
    if (!(url.hostname.endsWith("facebook.com") && url.pathname === "/l.php")) {
      return null
    }
    const target = new URL(url.searchParams.get("u") ?? "")
    return target.protocol === "https:" ? target.toString() : null
  } catch {
    return null
  }
}

/**
 * A GIF comment is an `animated_image_*` attachment. `media.image.src` is only
 * a resized still preview, so the original GIF comes first — Facebook's own
 * resolved `unshimmed_url`, else the target unwrapped from the `l.php`
 * redirect; the video rendition and the preview are fallbacks. The original
 * lives on a third-party host (Giphy, Tenor…), so it is fetched without the
 * token.
 */
function gifAttachmentCandidates(
  attachment: CommentAttachmentResponse,
): { url: string; authorize: boolean }[] {
  const originalGifUrl =
    toHttpsUrl(attachment.unshimmed_url) ??
    unwrapFacebookRedirectUrl(attachment.url) ??
    unwrapFacebookRedirectUrl(attachment.target?.url)
  const candidates = [
    originalGifUrl && { url: originalGifUrl, authorize: false },
    attachment.media?.source && {
      url: attachment.media.source,
      authorize: true,
    },
    attachment.media?.image?.src && {
      url: attachment.media.image.src,
      authorize: true,
    },
  ]
  return candidates.filter((candidate) => Boolean(candidate)) as {
    url: string
    authorize: boolean
  }[]
}

async function downloadFirstGifCandidate(
  ctx: Context<MessengerAuthValue>,
  attachment: CommentAttachmentResponse,
): Promise<IncomingAttachment | undefined> {
  for (const { url, authorize } of gifAttachmentCandidates(attachment)) {
    try {
      return await getMessageAttachmentEntity({
        ctx,
        attachment: { type: "image", payload: { url } },
        authorize,
        requireMedia: true,
      })
    } catch (error) {
      logger.warn({ err: error, url }, "Failed to download comment GIF")
    }
  }
  return
}

/**
 * Fetches a comment's attachment and, for photo and GIF attachments, downloads
 * and uploads it to storage as an IncomingAttachment. Other attachment types
 * (video_inline, share, sticker) are reported by type only — a video comment's
 * file is taken from the `feed` webhook's `video` URL instead (see
 * `receiveComment`).
 */
export const getCommentAttachment = async (props: {
  ctx: Context<MessengerAuthValue>
  input: { commentId: string }
}): Promise<CommentAttachmentLookup> => {
  const { ctx, input } = props
  const { version = DEFAULT_API_VERSION } = ctx.auth
  const endpoint = `${version}/${input.commentId}`

  const res = await rescue(endpoint, () =>
    facebookGraphClient.get<{
      attachment?: CommentAttachmentResponse
      live_broadcast_timestamp?: number | null
    }>(endpoint, {
      headers: {
        Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
      },
      searchParams: {
        // Rides on this lookup, which already runs once per comment, so
        // telling a live comment apart costs no extra Graph call.
        fields: `${COMMENT_ATTACHMENT_FIELDS},${COMMENT_LIVE_FIELD}`,
      },
    }),
  )

  const type = res.attachment?.type ?? null
  const liveState = hasLiveBroadcastTimestamp(res.live_broadcast_timestamp)
    ? await liveStateOfComment(ctx, input.commentId)
    : null
  const isLive = liveState !== null
  const imageUrl = res.attachment?.media?.image?.src

  if (type === "photo" && imageUrl) {
    const attachment = await getMessageAttachmentEntity({
      ctx,
      attachment: { type: "image", payload: { url: imageUrl } },
    }).catch((error): IncomingAttachment | undefined => {
      logger.error(error, "Failed to download comment attachment")
      return
    })
    return { type, attachment, isLive, liveState }
  }

  if (res.attachment && type?.startsWith("animated_image")) {
    const attachment = await downloadFirstGifCandidate(ctx, res.attachment)
    return { type, attachment, isLive, liveState }
  }

  return { type, isLive, liveState }
}

/**
 * Hides or unhides a comment on Facebook via is_hidden field.
 */
export const hideComment = (
  auth: MessengerAuthValue,
  commentId: string,
  hidden: boolean,
): Promise<{ success: boolean }> => {
  const { version = DEFAULT_API_VERSION } = auth
  const endpoint = `${version}/${commentId}`

  return rescue(endpoint, () =>
    facebookGraphClient.post<{ success: boolean }>(endpoint, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      json: { is_hidden: hidden },
    }),
  )
}

export type FacebookPostComment = {
  id: string
  message?: string
  created_time: string
  from?: { id: string; name?: string }
  parent?: { id: string }
  message_tags?: { id?: string; name?: string }[]
  is_hidden?: boolean
}

export type FacebookPostCommentPage = {
  comments: FacebookPostComment[]
  /** Cursor for the next page; absent on the last one. */
  nextCursor?: string
  /** How long the usage headers ask the next read to wait; `null` when none. */
  pauseMs: number | null
}

/**
 * One page of a post's comments, newest first.
 *
 * `filter=stream` is required: Graph defaults this edge to `toplevel`, which
 * omits replies. `order=reverse_chronological` lets the caller stop at the
 * first comment older than its window.
 */
export const listPostComments = (props: {
  auth: MessengerAuthValue
  postId: string
  after?: string
}): Promise<FacebookPostCommentPage> => {
  const { auth, postId, after } = props
  const { version = DEFAULT_API_VERSION } = auth
  const endpoint = `${version}/${postId}/comments`

  return rescue(endpoint, async () => {
    const { data: res, headers } = await facebookGraphClient.getWithHeaders<{
      data: FacebookPostComment[]
      paging?: { cursors?: { after?: string }; next?: string }
    }>(endpoint, {
      headers: { Authorization: `Bearer ${auth.tokens.accessToken}` },
      searchParams: {
        fields:
          "id,message,created_time,from{id,name},parent{id},message_tags,is_hidden",
        order: "reverse_chronological",
        filter: "stream",
        // Graph drops "low quality" comments of a live video by default.
        live_filter: "no_filter",
        limit: "100",
        ...(after ? { after } : {}),
      },
    })
    return {
      comments: res.data,
      nextCursor: res.paging?.next ? res.paging.cursors?.after : undefined,
      pauseMs: usagePauseMs(headers),
    }
  })
}
