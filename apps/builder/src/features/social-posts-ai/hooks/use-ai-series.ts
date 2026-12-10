"use client"

import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/** Every read of the series, so the list shows what a change did (invariant 21). */
const useInvalidateAiSeries = () => {
  const queryClient = useQueryClient()
  return () =>
    queryClient.invalidateQueries({
      queryKey: orpc.socialPostsAiSeriesAPIs.key(),
    })
}

/** The workspace's series, newest first, paged by their id; only the pages asked for are read. */
export const useAiSeriesList = (workspaceId: string) =>
  useInfiniteQuery(
    orpc.socialPostsAiSeriesAPIs.privateListAiSeriesAPI.infiniteOptions({
      getNextPageParam: (page) => page.nextCursor,
      initialPageParam: undefined as string | undefined,
      input: (cursor: string | undefined) => ({ cursor, workspaceId }),
    }),
  )

export const useCreateAiSeries = () => {
  const invalidate = useInvalidateAiSeries()
  return useMutation(
    orpc.socialPostsAiSeriesAPIs.privateCreateAiSeriesAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}

export const useUpdateAiSeries = () => {
  const invalidate = useInvalidateAiSeries()
  return useMutation(
    orpc.socialPostsAiSeriesAPIs.privateUpdateAiSeriesAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}

export const usePauseAiSeries = () => {
  const invalidate = useInvalidateAiSeries()
  return useMutation(
    orpc.socialPostsAiSeriesAPIs.privatePauseAiSeriesAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}

export const useResumeAiSeries = () => {
  const invalidate = useInvalidateAiSeries()
  return useMutation(
    orpc.socialPostsAiSeriesAPIs.privateResumeAiSeriesAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}

export const useEndAiSeries = () => {
  const invalidate = useInvalidateAiSeries()
  return useMutation(
    orpc.socialPostsAiSeriesAPIs.privateEndAiSeriesAPI.mutationOptions({
      onSettled: invalidate,
    }),
  )
}
