"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/**
 * What the AI understands about one destination. Never polls: a build is
 * reported by the `pageProfileChanged` realtime event (see the view); the
 * socket replays what it missed and a resync refetches every active query.
 */
export const usePageProfile = (
  workspaceId: string,
  destinationId: string | undefined,
) =>
  useQuery(
    orpc.socialPostsAiAPIs.privateGetPageProfileAPI.queryOptions({
      enabled: Boolean(destinationId),
      input: { destinationId: destinationId ?? "", workspaceId },
    }),
  )

/** The profile and the Posts status that reports it (invariant 21). */
const useInvalidatePageProfile = () => {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: orpc.socialPostsAiAPIs.privateGetPageProfileAPI.key(),
      }),
      queryClient.invalidateQueries({
        queryKey: orpc.socialPostsAiAPIs.privateGetStatusAPI.key(),
      }),
    ])
}

export const useUpdatePageProfile = () => {
  const invalidate = useInvalidatePageProfile()
  return useMutation(
    orpc.socialPostsAiAPIs.privateUpdatePageProfileAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}

export const useRebuildPageProfile = () => {
  const invalidate = useInvalidatePageProfile()
  return useMutation(
    orpc.socialPostsAiAPIs.privateRebuildPageProfileAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}
