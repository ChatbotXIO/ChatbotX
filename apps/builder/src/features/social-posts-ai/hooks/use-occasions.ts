"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/** The shop's own dates and the days AI may write about; reads nothing until the sheet opens. */
export const useOccasions = (workspaceId: string, enabled: boolean) =>
  useQuery(
    orpc.socialPostsAiAPIs.privateListOccasionsAPI.queryOptions({
      enabled,
      input: { workspaceId },
    }),
  )

export type OwnDateView = NonNullable<
  ReturnType<typeof useOccasions>["data"]
>["ownDates"][number]

/** Every read of the occasions, so the list shows what a change did (invariant 21). */
const useInvalidateOccasions = () => {
  const queryClient = useQueryClient()
  return () =>
    queryClient.invalidateQueries({
      queryKey: orpc.socialPostsAiAPIs.privateListOccasionsAPI.key(),
    })
}

export const useSaveOccasion = () =>
  useMutation(
    orpc.socialPostsAiAPIs.privateSaveOccasionAPI.mutationOptions({
      onSettled: useInvalidateOccasions(),
    }),
  )

export const useDeleteOccasion = () =>
  useMutation(
    orpc.socialPostsAiAPIs.privateDeleteOccasionAPI.mutationOptions({
      onSettled: useInvalidateOccasions(),
    }),
  )
