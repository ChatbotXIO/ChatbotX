import { formatMetaMessageText } from "@chatbotx.io/utils/meta-text-formatting"
import { usagePauseMs } from "@chatbotx.io/utils/meta-usage"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import {
  getInstagramAccountNode,
  getInstagramGraphClient,
} from "../lib/http-client"
import {
  INSTAGRAM_MESSAGE_METADATA,
  type InstagramAuthValue,
  type InstagramMessageAttachmentPayload,
  type InstagramSendMessage,
  type InstagramSendMessageResponse,
} from "../schema"

export const replyToComment = (
  auth: InstagramAuthValue,
  commentId: string,
  message: string | null,
): Promise<{ id: string }> => {
  const version = auth.metadata.version ?? DEFAULT_API_VERSION
  const endpoint = `${version}/${commentId}/replies`

  return rescue(endpoint, () =>
    getInstagramGraphClient(auth).post<{ id: string }>(endpoint, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      json: { message },
      retry: 0,
    }),
  )
}

export const deleteComment = (
  auth: InstagramAuthValue,
  commentId: string,
): Promise<{ success: boolean }> => {
  const version = auth.metadata.version ?? DEFAULT_API_VERSION
  const endpoint = `${version}/${commentId}`

  return rescue(endpoint, () =>
    getInstagramGraphClient(auth).delete<{ success: boolean }>(endpoint, {
      headers: {
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
    }),
  )
}

export const hideComment = (
  auth: InstagramAuthValue,
  commentId: string,
  hidden: boolean,
): Promise<{ success: boolean }> => {
  const version = auth.metadata.version ?? DEFAULT_API_VERSION
  const endpoint = `${version}/${commentId}`

  return rescue(endpoint, () =>
    getInstagramGraphClient(auth).post<{ success: boolean }>(endpoint, {
      headers: {
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      searchParams: { hide: String(hidden) },
    }),
  )
}

/**
 * Sends a private DM reply to the author of a comment with an arbitrary
 * message payload (text, attachment, quick replies, …) — used by flow-based
 * private replies to deliver the *first* outgoing message of the run. On
 * graph.instagram.com (Instagram Login), messages are sent through the
 * `me/messages` endpoint — matching `sendMessage` in `apis/message.ts` — using the comment
 * id as the recipient reference (Meta's comment_id-anchored Send API, which
 * bypasses the normal messaging-window requirement).
 *
 * Stamps `message.metadata` like every other Instagram send path so the
 * message_echo webhook (`handlers/webhook.ts`) recognizes and skips our own
 * echo instead of re-ingesting it as an incoming message.
 */
export const sendPrivateReplyMessage = (
  auth: InstagramAuthValue,
  commentId: string,
  message: InstagramSendMessage | InstagramMessageAttachmentPayload,
): Promise<InstagramSendMessageResponse> => {
  const version = auth.metadata.version ?? DEFAULT_API_VERSION
  const endpoint = `${version}/${getInstagramAccountNode(auth)}/messages`

  return rescue(endpoint, () =>
    getInstagramGraphClient(auth).post<InstagramSendMessageResponse>(endpoint, {
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      json: {
        recipient: { comment_id: commentId },
        message: {
          ...formatMetaMessageText(message),
          metadata: INSTAGRAM_MESSAGE_METADATA,
        },
      },
      retry: 0,
    }),
  )
}

export const sendPrivateReply = (
  auth: InstagramAuthValue,
  commentId: string,
  message: string,
): Promise<InstagramSendMessageResponse> =>
  sendPrivateReplyMessage(auth, commentId, { text: message })

type InstagramMediaCommentFields = {
  id: string
  text?: string
  timestamp: string
  username?: string
  from?: { id: string; username?: string }
  parent_id?: string
  hidden?: boolean
}

type InstagramGraphPaging = {
  cursors?: { after?: string }
  next?: string
}

export type InstagramMediaComment = InstagramMediaCommentFields & {
  replies?: {
    data: InstagramMediaCommentFields[]
    paging?: InstagramGraphPaging
  }
}

export type InstagramCommentRepliesPage = {
  comments: InstagramMediaCommentFields[]
  /** Cursor for the next page; absent on the last one. */
  nextCursor?: string
  /** How long the usage headers ask the next read to wait; `null` when none. */
  pauseMs: number | null
}

export type InstagramMediaCommentPage = {
  comments: InstagramMediaComment[]
  /** Cursor for the next page; absent on the last one. */
  nextCursor?: string
  /** How long the usage headers ask the next read to wait; `null` when none. */
  pauseMs: number | null
}

const MEDIA_COMMENT_FIELDS =
  "id,text,timestamp,username,from{id,username},parent_id,hidden"

/**
 * One page of a media's top-level comments, each carrying its replies. The
 * edge has no ordering parameter, so the caller cannot stop early on age.
 */
export const listMediaComments = (props: {
  auth: InstagramAuthValue
  mediaId: string
  after?: string
}): Promise<InstagramMediaCommentPage> => {
  const { auth, mediaId, after } = props
  const version = auth.metadata.version ?? DEFAULT_API_VERSION
  const endpoint = `${version}/${mediaId}/comments`

  return rescue(endpoint, async () => {
    const { data: res, headers } = await getInstagramGraphClient(
      auth,
    ).getWithHeaders<{
      data: InstagramMediaComment[]
      paging?: InstagramGraphPaging
    }>(endpoint, {
      headers: { Authorization: `Bearer ${auth.tokens.accessToken}` },
      searchParams: {
        fields: `${MEDIA_COMMENT_FIELDS},replies{${MEDIA_COMMENT_FIELDS}}`,
        limit: "50",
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

/**
 * One page of the replies of one comment, for a comment whose nested `replies`
 * (in {@link listMediaComments}) came back with a next page.
 */
export const listMediaCommentReplies = (props: {
  auth: InstagramAuthValue
  commentId: string
  after?: string
}): Promise<InstagramCommentRepliesPage> => {
  const { auth, commentId, after } = props
  const version = auth.metadata.version ?? DEFAULT_API_VERSION
  const endpoint = `${version}/${commentId}/replies`

  return rescue(endpoint, async () => {
    const { data: res, headers } = await getInstagramGraphClient(
      auth,
    ).getWithHeaders<{
      data: InstagramMediaCommentFields[]
      paging?: InstagramGraphPaging
    }>(endpoint, {
      headers: { Authorization: `Bearer ${auth.tokens.accessToken}` },
      searchParams: {
        fields: MEDIA_COMMENT_FIELDS,
        limit: "50",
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
