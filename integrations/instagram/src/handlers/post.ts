import { type PostHandlers, withMetaGraphReadErrors } from "@chatbotx.io/sdk"
import { listMediaCommentReplies, listMediaComments } from "../apis/comment"
import {
  collectMediaMetrics,
  getManagedMedia,
  listManagedMedia,
} from "../apis/post"
import { listMediaPostComments } from "../apis/post-comments"
import { mapToChannelError } from "../lib/error-mapper"
import type { InstagramAuthValue } from "../schema"

export const postHandlers: PostHandlers<InstagramAuthValue> = {
  listPosts: async ({ ctx, data }) =>
    await withMetaGraphReadErrors(
      () =>
        listManagedMedia({
          auth: ctx.auth,
          cursor: data.cursor,
          limit: data.limit,
        }),
      mapToChannelError,
    ),
  getPost: async ({ ctx, data }) =>
    await withMetaGraphReadErrors(
      () => getManagedMedia({ auth: ctx.auth, postId: data.postId }),
      mapToChannelError,
    ),
  getPostsMetrics: async ({ ctx, data }) =>
    await collectMediaMetrics({
      postIds: data.postIds,
      readOne: (postId) => getManagedMedia({ auth: ctx.auth, postId }),
      toChannelError: mapToChannelError,
    }),
  listComments: async ({ ctx, data }) =>
    await listMediaPostComments({
      cursor: data.cursor,
      ownerId: ctx.auth.metadata.igId,
      readers: {
        readTopLevel: (after) =>
          listMediaComments({
            auth: ctx.auth,
            mediaId: data.postId,
            after,
          }),
        readReplies: ({ commentId, after }) =>
          listMediaCommentReplies({ auth: ctx.auth, commentId, after }),
      },
    }),
}
