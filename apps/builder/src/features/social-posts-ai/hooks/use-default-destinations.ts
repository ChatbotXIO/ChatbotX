import { useQuery } from "@tanstack/react-query"
import { usePublishDestinations } from "@/features/social-posts/hooks/use-publish-destinations"
import {
  flattenDestinations,
  isDestinationSelectable,
} from "@/features/social-posts/lib/publish-destination-options"
import { orpc } from "@/lib/orpc/query"

/**
 * The pages a new AI post goes to until the seller picks. It mirrors the
 * server's rule for an omitted `destinations` (`resolveDestinations` in
 * `packages/business/src/social-post-ai/destinations.ts`): the ready pages of
 * the latest post, else every ready page. Keep the two in step.
 * `isPending` is true until both lists have answered; `isError` when either
 * failed, so a caller never starts on a silently empty page list.
 */
export const useDefaultDestinations = (workspaceId: string) => {
  const destinations = usePublishDestinations(workspaceId)
  const latestPost = useQuery(
    orpc.socialPostsAPIs.privateListSocialPostsAPI.queryOptions({
      input: { limit: 1, workspaceId },
    }),
  )
  const ready = flattenDestinations(destinations.data?.items ?? []).filter(
    isDestinationSelectable,
  )
  const latestIds = new Set(
    latestPost.data?.items[0]?.targets.map((target) => target.destination.id),
  )
  const usedAgain = ready.filter((destination) => latestIds.has(destination.id))
  return {
    ids: (usedAgain.length > 0 ? usedAgain : ready).map(
      (destination) => destination.id,
    ),
    isError: destinations.isError || latestPost.isError,
    isPending: destinations.isPending || latestPost.isPending,
    refetch: () => {
      destinations.refetch()
      latestPost.refetch()
    },
  }
}
