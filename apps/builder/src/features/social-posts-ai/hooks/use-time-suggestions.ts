"use client"

import { useQuery } from "@tanstack/react-query"
import { isTargetTimeValid } from "@/features/social-posts/lib/composer-state"
import { orpc } from "@/lib/orpc/query"

const SUGGESTIONS_STALE_MS = 5 * 60 * 1000

/** Up to three suggested posting times of one destination (no AI call; cached for a few minutes). A time that has passed or is too soon is never offered. */
export const useTimeSuggestions = (
  workspaceId: string,
  destinationId: string | undefined,
) =>
  useQuery(
    orpc.socialPostsAiAPIs.privateSuggestTimesAPI.queryOptions({
      enabled: destinationId !== undefined,
      input: { destination: destinationId, workspaceId },
      select: (data) => ({
        suggestions: data.suggestions.filter((option) =>
          isTargetTimeValid(new Date(option.at)),
        ),
      }),
      staleTime: SUGGESTIONS_STALE_MS,
    }),
  )
