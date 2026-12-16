"use client"

import { useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { useWorkspaceRealtimeContext } from "@/features/realtime/workspace-realtime-provider"
import { orpc } from "@/lib/orpc/query"
import { socialPostQueryKeys } from "./use-social-post-realtime-sync"

/** The reads a Posts screen waits on an event for (an AI job, a plan, a page profile, a file being converted) and the posts. */
const awaitedQueryKeys = () => [
  orpc.socialPostsAiAPIs.privateGetMediaAPI.key(),
  orpc.socialPostsAiAPIs.privateGetPlanAPI.key(),
  orpc.socialPostsAiAPIs.privateGetPageProfileAPI.key(),
  orpc.mediaLibraryAPI.getMediaLibraryFile.key(),
  ...socialPostQueryKeys(),
]

/**
 * Reads the Posts data again when the realtime socket comes back. The gateway
 * replays missed events only to a client that had received one before (it has a
 * cursor), and a socket that could not open at first never asks for any. An AI
 * image that finished during such an outage would keep its spinner until the
 * page is reloaded. Only mounted queries refetch.
 */
export function usePostsReconnectRefetch(): void {
  const queryClient = useQueryClient()
  const { status } = useWorkspaceRealtimeContext()
  const wasClosed = useRef(false)
  useEffect(() => {
    if (status === "closed") {
      wasClosed.current = true
      return
    }
    if (status !== "open" || !wasClosed.current) {
      return
    }
    wasClosed.current = false
    for (const queryKey of awaitedQueryKeys()) {
      queryClient.invalidateQueries({ queryKey })
    }
  }, [queryClient, status])
}
