"use client"

import { type QueryClient, useQuery } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/** What the Posts AI can do now (the connected AI, the quota), read by the workspace. */
export const useAiStatus = (
  workspaceId: string,
  options: { enabled?: boolean; staleTime?: number } = {},
) =>
  useQuery(
    orpc.socialPostsAiAPIs.privateGetStatusAPI.queryOptions({
      ...options,
      input: { workspaceId },
    }),
  )

/** The status is out of date (an AI was connected, changed or lost): read it again (invariant 21). */
export const invalidateAiStatus = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({
    queryKey: orpc.socialPostsAiAPIs.privateGetStatusAPI.key(),
  })
