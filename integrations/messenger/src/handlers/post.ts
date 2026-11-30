import {
  type ChannelError,
  type ChannelPostComment,
  decodePostCommentCursor,
  encodePostCommentCursor,
  mapMetaGraphReadError,
  type PostHandlers,
  withChannelErrors,
} from "@chatbotx.io/sdk"
import { z } from "zod"
import { type FacebookPostComment, listPostComments } from "../apis/comment"
import { getLiveState, readLiveBroadcast } from "../apis/live-video"
import { getManagedPost, getPostsMetrics, listPagePosts } from "../apis/post"
import { mapToChannelError } from "../lib/error-mapper"
import type { MessengerAuthValue } from "../schema"

const messengerCursorSchema = z.object({ after: z.string().min(1) })

const toChannelPostComment = (
  comment: FacebookPostComment,
  pageId: string,
): ChannelPostComment => ({
  author: { id: comment.from?.id ?? null, name: comment.from?.name ?? null },
  createdAt: new Date(comment.created_time),
  fromOwner: comment.from?.id ? comment.from.id === pageId : null,
  hidden: comment.is_hidden ?? null,
  id: comment.id,
  parentId: comment.parent?.id ?? null,
  text: comment.message ?? "",
})

const mapPostReadError = (error: unknown): ChannelError =>
  mapMetaGraphReadError(error, mapToChannelError(error))

export const postHandlers: PostHandlers<MessengerAuthValue> = {
  listPosts: async ({ ctx, data }) =>
    await withChannelErrors(
      () =>
        listPagePosts({
          auth: ctx.auth,
          cursor: data.cursor,
          limit: data.limit,
        }),
      mapPostReadError,
    ),
  getPost: async ({ ctx, data }) =>
    await withChannelErrors(
      () => getManagedPost({ auth: ctx.auth, postId: data.postId }),
      mapPostReadError,
    ),
  getPostsMetrics: async ({ ctx, data }) =>
    await getPostsMetrics({ auth: ctx.auth, postIds: data.postIds }),
  getLiveState: async ({ ctx, data }) =>
    await getLiveState({ auth: ctx.auth, postId: data.postId }),
  readLiveBroadcast: async ({ ctx, data }) =>
    await readLiveBroadcast({ auth: ctx.auth, liveVideoId: data.liveVideoId }),
  listComments: async ({ ctx, data }) => {
    const page = await listPostComments({
      auth: ctx.auth,
      postId: data.postId,
      after: data.cursor
        ? decodePostCommentCursor(data.cursor, messengerCursorSchema).after
        : undefined,
    })
    return {
      items: page.comments.map((comment) =>
        toChannelPostComment(comment, ctx.auth.metadata.pageId),
      ),
      nextCursor: page.nextCursor
        ? encodePostCommentCursor({ after: page.nextCursor })
        : null,
      pauseMs: page.pauseMs,
    }
  },
}
