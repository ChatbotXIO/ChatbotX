"use client"

import { useQuery } from "@tanstack/react-query"
import { useWorkspaceRealtimeEvents } from "@/features/realtime/use-workspace-realtime-events"
import { orpc } from "@/lib/orpc/query"

/**
 * One AI media job, read through `getMedia` and kept current by the
 * `aiMediaJobChanged` realtime event. Never polls: the socket replays what it
 * missed, and `usePostsReconnectRefetch` reads it again after an outage.
 * `jobId` null reads nothing.
 */
export const useAiMediaJob = (workspaceId: string, jobId: string | null) => {
  const job = useQuery(
    orpc.socialPostsAiAPIs.privateGetMediaAPI.queryOptions({
      enabled: jobId !== null,
      input: { id: jobId ?? "", workspaceId },
    }),
  )
  const { refetch } = job
  useWorkspaceRealtimeEvents({
    aiMediaJobChanged: (event) => {
      if (event.data.jobId === jobId) {
        refetch()
      }
    },
  })
  return job
}
