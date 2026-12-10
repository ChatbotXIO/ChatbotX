"use client"

import {
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { invalidateSocialPost } from "@/features/social-posts/lib/invalidate-social-post"
import { postActionErrorMessage } from "@/features/social-posts/lib/quota-message"
import { orpc } from "@/lib/orpc/query"
import {
  APPROVE_FAILURE_KEYS,
  type ApproveFailure,
  approveFailureOf,
} from "../lib/approve-failure"

/** Posts read at a time; the rest load on demand. */
const AWAITING_PAGE_SIZE = 30

/** The posts across the loaded pages of an awaiting-approval read. */
const countAwaitingPosts = (
  pages: readonly { items: readonly unknown[] }[],
): number => pages.reduce((sum, page) => sum + page.items.length, 0)

/**
 * The posts that wait for a person, `pending` (before their slot) or `expired`,
 * soonest first, a page at a time (keyset on the slot and id). A
 * `socialPostChanged` realtime event re-reads them through the Posts layout's
 * one listener (`useSocialPostRealtimeSync`, debounced), never one per list;
 * nothing is polled.
 */
export const useAwaitingApproval = (
  workspaceId: string,
  state: "expired" | "pending",
) =>
  useInfiniteQuery(
    orpc.socialPostsAiSeriesAPIs.privateListAwaitingApprovalSocialPostsAPI.infiniteOptions(
      {
        getNextPageParam: (page) => page.nextCursor,
        initialPageParam: undefined as string | undefined,
        input: (cursor: string | undefined) => ({
          cursor,
          limit: AWAITING_PAGE_SIZE,
          state,
          workspaceId,
        }),
      },
    ),
  )

/** Re-reads the waiting lists and the post lists after a decision (invariant 21). */
const invalidateApproval = async (
  queryClient: QueryClient,
  workspaceId: string,
  postIds: readonly string[],
): Promise<void> => {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey:
        orpc.socialPostsAiSeriesAPIs.privateListAwaitingApprovalSocialPostsAPI.key(),
    }),
    ...postIds.map((id) => invalidateSocialPost(queryClient, workspaceId, id)),
  ])
}

export const useApprovePost = (workspaceId: string) => {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.socialPostsApprovalAPIs.privateApproveSocialPostAPI.mutationOptions({
      onSettled: (_data, _error, variables) =>
        invalidateApproval(queryClient, workspaceId, [variables.id]),
    }),
  )
}

export const useRejectPost = (workspaceId: string) => {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.socialPostsApprovalAPIs.privateRejectSocialPostAPI.mutationOptions({
      onSettled: (_data, _error, variables) =>
        invalidateApproval(queryClient, workspaceId, [variables.id]),
    }),
  )
}

export const useApproveManyPosts = (workspaceId: string) => {
  const queryClient = useQueryClient()
  return useMutation(
    orpc.socialPostsApprovalAPIs.privateApproveManySocialPostsAPI.mutationOptions(
      {
        onSettled: (_data, _error, variables) =>
          invalidateApproval(
            queryClient,
            workspaceId,
            variables.posts.map((post) => post.id),
          ),
      },
    ),
  )
}

/**
 * Tells the person why a decision was refused (a toast) and returns the
 * failure, so the caller can act on `factsChanged` (it is not a toast: the
 * post shows what changed and asks again).
 */
export const useReportApprovalFailure = () => {
  const t = useTranslations()
  return (error: Error): ApproveFailure => {
    const failure = approveFailureOf(error)
    if (failure.kind === "other") {
      toast.error(postActionErrorMessage(error, t))
    } else if (failure.kind !== "factsChanged") {
      toast.error(t(APPROVE_FAILURE_KEYS[failure.kind]))
    }
    return failure
  }
}

/**
 * How many posts wait for a person, in time or past it: the loaded first
 * page(s), with `hasMore` when another page exists (shown as "n+"); `inTime`
 * and `late` give the two parts. `isPending`
 * holds until both reads have answered; a failed read counts as none.
 */
export const useAwaitingTotal = (workspaceId: string) => {
  const pending = useAwaitingApproval(workspaceId, "pending")
  const expired = useAwaitingApproval(workspaceId, "expired")
  const inTime = countAwaitingPosts(pending.data?.pages ?? [])
  const late = countAwaitingPosts(expired.data?.pages ?? [])
  return {
    count: inTime + late,
    hasMore: pending.hasNextPage || expired.hasNextPage,
    /** The posts past their time, apart from the ones still in time. */
    late: { count: late, hasMore: expired.hasNextPage },
    /** The posts still in time. */
    inTime: { count: inTime, hasMore: pending.hasNextPage },
    isError:
      (pending.isError && !pending.data) || (expired.isError && !expired.data),
    isPending: pending.isPending || expired.isPending,
    refetch: () => Promise.all([pending.refetch(), expired.refetch()]),
  }
}
