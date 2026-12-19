"use client"

import { useQuery } from "@tanstack/react-query"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"

/**
 * The workspace's AI Platform status (enabled, provider, models with credit
 * prices, default models) for the flow editor. Read-only; cached for a minute.
 */
export const useAiPlatformStatus = () => {
  const workspaceId = useWorkspaceId()
  return useQuery({
    ...orpc.aiPlatformAPI.getStatus.queryOptions({ input: { workspaceId } }),
    staleTime: 60_000,
  })
}
