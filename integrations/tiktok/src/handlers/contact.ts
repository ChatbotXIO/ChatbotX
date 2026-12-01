import {
  ChannelError,
  ChannelErrorCategory,
  type ChannelPostDetails,
  type ContactHandlers,
} from "@chatbotx.io/sdk"
import { getTrackedVideoDetails } from "../apis/video"
import { buildTiktokVideoUrl } from "../lib/post-link"
import type { TiktokAuthValue } from "../schema"

/**
 * Failures that mean "TikTok cannot describe this video right now" rather than
 * "the connection is broken": a missing `video.list` scope, a video the list
 * does not return yet, or a list that ignored the filter.
 */
const PARTIAL_DETAILS_CATEGORIES: ReadonlySet<ChannelErrorCategory> = new Set([
  ChannelErrorCategory.AUTH_FAILED,
  ChannelErrorCategory.NOT_FOUND,
  ChannelErrorCategory.UNKNOWN,
])

// Contact name comes from content.from in the webhook payload (set in incoming-message.ts).
// Customer avatar is not available — TikTok's Business Messaging API requires Messaging Partner
// approval to access the conversations endpoint that returns user_avatar.
export const contactHandlers: Partial<ContactHandlers<TiktokAuthValue>> = {
  // Only a `ChannelError` becomes a partial result. A rejected access token
  // (`TiktokAuthException`) and a Business API failure (`TiktokAPIException`)
  // are not `ChannelError`s and are re-thrown, so the SDK can refresh the token
  // and retry.
  getPostDetails: async ({ ctx, data }): Promise<ChannelPostDetails> => {
    try {
      return await getTrackedVideoDetails({
        auth: ctx.auth,
        postId: data.postId,
      })
    } catch (error) {
      if (
        error instanceof ChannelError &&
        PARTIAL_DETAILS_CATEGORIES.has(error.category)
      ) {
        return {
          partial: true,
          permalink: buildTiktokVideoUrl(
            ctx.auth.metadata.username,
            data.postId,
          ),
        }
      }
      throw error
    }
  },
}
