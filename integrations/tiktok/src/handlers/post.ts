import { ChannelErrorCategory, type PostHandlers } from "@chatbotx.io/sdk"
import {
  getManagedVideo,
  getVideosMetrics,
  listManagedVideos,
} from "../apis/video"
import { TiktokAPIException } from "../exception"
import { mapToChannelError } from "../lib/error-mapper"
import { listVideoComments } from "../lib/post-comments"
import type { TiktokAuthValue } from "../schema"

/**
 * A refused permission is a `ChannelError` the sync shows as "reconnect". Every
 * other failure is rethrown as it is: a `TiktokAuthException` must reach the
 * SDK's refresh-and-retry (which wraps this handler), and the rest stay
 * retryable.
 */
const withPermissionErrors = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read()
  } catch (error) {
    if (error instanceof TiktokAPIException) {
      const mapped = mapToChannelError(error)
      if (mapped.category === ChannelErrorCategory.PERMISSION_DENIED) {
        throw mapped
      }
    }
    throw error
  }
}

export const postHandlers: PostHandlers<TiktokAuthValue> = {
  listPosts: async ({ ctx, data }) =>
    await withPermissionErrors(() =>
      listManagedVideos({
        auth: ctx.auth,
        cursor: data.cursor,
        limit: data.limit,
      }),
    ),
  getPost: async ({ ctx, data }) =>
    await withPermissionErrors(() =>
      getManagedVideo({ auth: ctx.auth, postId: data.postId }),
    ),
  getPostsMetrics: async ({ ctx, data }) =>
    await withPermissionErrors(() =>
      getVideosMetrics({ auth: ctx.auth, postIds: data.postIds }),
    ),
  listComments: async ({ ctx, data }) =>
    await listVideoComments({
      auth: ctx.auth,
      cursor: data.cursor,
      postId: data.postId,
    }),
}
