"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { invalidateSocialPost } from "@/features/social-posts/lib/invalidate-social-post"
import { orpc } from "@/lib/orpc/query"

/**
 * Changes what the Posts AI screens keep about a draft on the server
 * (`SocialPost.aiStudio`: a key left out stays, `null` removes it). It then
 * refreshes the post and the lists that show it, unless the caller does that
 * itself (`refresh: false`: a save that ends with its own refresh, or a write
 * nothing on screen reads back).
 */
export const useAiStudioUpdate = (
  workspaceId: string,
  { refresh = true }: { refresh?: boolean } = {},
) => {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.socialPostsAPIs.privateUpdateSocialPostAiStudioAPI.mutationOptions({
      onSuccess: refresh
        ? (_, variables) =>
            invalidateSocialPost(queryClient, workspaceId, variables.id)
        : undefined,
    }),
  )
}
