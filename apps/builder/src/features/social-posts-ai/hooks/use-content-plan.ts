"use client"

import { SOCIAL_POST_PLAN_DRAFTING_LEASE_MS } from "@chatbotx.io/database/partials"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { useWorkspaceRealtimeEvents } from "@/features/realtime/use-workspace-realtime-events"
import { orpc } from "@/lib/orpc/query"

/** After the plan is stalled (twice the lease), so the read is sure to find it so. */
const LEASE_MARGIN_MS = 2000
/** The one more read, when the first still found the same hold. */
const LEASE_SECOND_MARGIN_MS = 30_000

/**
 * One content plan, read through `getPlan` and kept current by the
 * `socialPostPlanChanged` realtime event while its drafts are written. Never
 * polls: the socket replays what it missed and `usePostsReconnectRefetch`
 * reads it again after an outage. A null `planId` reads nothing.
 */
export const useContentPlan = (workspaceId: string, planId: string | null) => {
  const plan = useQuery(
    orpc.socialPostsAiAPIs.privateGetPlanAPI.queryOptions({
      enabled: planId !== null,
      input: { id: planId ?? "", workspaceId },
    }),
  )
  const { refetch } = plan
  useWorkspaceRealtimeEvents({
    socialPostPlanChanged: (event) => {
      if (event.data.planId === planId) {
        refetch()
      }
    },
  })
  // One timer, not a poll: a drafting plan is stalled one whole lease after
  // its hold ran out, and nothing else would tell the screen. Reset whenever
  // the data changes (each settled line renews the hold and refetches). If that
  // read still finds the same hold (this device's clock ran ahead), ONE more
  // read follows later and no more.
  const leaseEnds = plan.data?.draftingLeaseExpiresAt
  const drafting = plan.data?.status === "drafting" && !plan.data.stalled
  // `refetch` changes with every read: through a ref, so a read never resets
  // the timer that asked for it.
  const refetchRef = useRef(refetch)
  useEffect(() => {
    refetchRef.current = refetch
  }, [refetch])
  useEffect(() => {
    if (!(drafting && leaseEnds)) {
      return
    }
    const wait =
      Math.max(0, Date.parse(leaseEnds) - Date.now()) +
      SOCIAL_POST_PLAN_DRAFTING_LEASE_MS +
      LEASE_MARGIN_MS
    let second: ReturnType<typeof setTimeout> | undefined
    let cancelled = false
    const first = setTimeout(async () => {
      const again = (await refetchRef.current()).data
      // The screen may have gone (or the plan changed) during the read.
      if (
        !cancelled &&
        again?.status === "drafting" &&
        !again.stalled &&
        again.draftingLeaseExpiresAt === leaseEnds
      ) {
        second = setTimeout(() => refetchRef.current(), LEASE_SECOND_MARGIN_MS)
      }
    }, wait)
    return () => {
      cancelled = true
      clearTimeout(first)
      clearTimeout(second)
    }
  }, [drafting, leaseEnds])
  return plan
}

/** The newest plan of the workspace, so the screen can reopen it; reads nothing when `enabled` is false. */
export const useLatestPlanId = (workspaceId: string, enabled: boolean) =>
  useQuery(
    orpc.socialPostsAiAPIs.privateListPlansAPI.queryOptions({
      enabled,
      input: { limit: 1, workspaceId },
      select: (page) => page.plans[0]?.id ?? null,
    }),
  )

/** Every plan read, so the list and the open plan show what a change did (invariant 21). */
const useInvalidatePlans = () => {
  const queryClient = useQueryClient()
  return () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: orpc.socialPostsAiAPIs.privateGetPlanAPI.key(),
      }),
      queryClient.invalidateQueries({
        queryKey: orpc.socialPostsAiAPIs.privateListPlansAPI.key(),
      }),
    ])
}

export const useCreatePlan = () => {
  const invalidate = useInvalidatePlans()
  return useMutation(
    orpc.socialPostsAiAPIs.privateCreatePlanAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}

export const useSkipPlanItem = () => {
  const invalidate = useInvalidatePlans()
  return useMutation(
    orpc.socialPostsAiAPIs.privateSkipPlanItemAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}

export const useRestorePlanItem = () => {
  const invalidate = useInvalidatePlans()
  return useMutation(
    orpc.socialPostsAiAPIs.privateRestorePlanItemAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}

export const useReplacePlanItem = () => {
  const invalidate = useInvalidatePlans()
  return useMutation(
    orpc.socialPostsAiAPIs.privateReplacePlanItemAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}

export const useStartPlanDrafts = () => {
  const invalidate = useInvalidatePlans()
  return useMutation(
    orpc.socialPostsAiAPIs.privateStartPlanDraftsAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}
