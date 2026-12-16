"use client"

import { type QueryClient, useQuery } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/**
 * What the Posts AI can do now (the connected AI, the quota), read by the
 * workspace. Every screen that opens reads it again: an AI is connected and
 * removed on the Integrations page, and the way back must not show the old answer.
 */
export const useAiStatus = (
  workspaceId: string,
  options: { enabled?: boolean } = {},
) =>
  useQuery(
    orpc.socialPostsAiAPIs.privateGetStatusAPI.queryOptions({
      ...options,
      input: { workspaceId },
      refetchOnMount: "always",
    }),
  )

/** The status is out of date (an AI was connected, changed or lost): read it again (invariant 21). */
export const invalidateAiStatus = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({
    queryKey: orpc.socialPostsAiAPIs.privateGetStatusAPI.key(),
  })
