import type { QueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"
import { socialPostListQueryKeys } from "./social-post-query-keys"

/** Refreshes the Posts list and its counts once, and the detail of each changed post. */
export const invalidateSocialPosts = async (
  queryClient: QueryClient,
  workspaceId: string,
  ids: readonly string[],
): Promise<void> => {
  await Promise.all([
    ...socialPostListQueryKeys().map((queryKey) =>
      queryClient.invalidateQueries({ queryKey }),
    ),
    ...ids.map((id) =>
      queryClient.invalidateQueries({
        queryKey: orpc.socialPostsAPIs.privateGetSocialPostAPI.key({
          input: { id, workspaceId },
        }),
      }),
    ),
  ])
}

/** {@link invalidateSocialPosts} for one post. */
export const invalidateSocialPost = (
  queryClient: QueryClient,
  workspaceId: string,
  id: string,
): Promise<void> => invalidateSocialPosts(queryClient, workspaceId, [id])
