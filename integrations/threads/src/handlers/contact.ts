import type { ContactHandlers } from "@chatbotx.io/sdk"
import { getPostDetails, toChannelPostDetails } from "../apis/post"
import type { ThreadsAuthValue } from "../schema"

export const contactHandlers: Partial<ContactHandlers<ThreadsAuthValue>> = {
  getPostDetails: async ({ ctx, data }) =>
    toChannelPostDetails(await getPostDetails(ctx.auth, data.postId)),
}
