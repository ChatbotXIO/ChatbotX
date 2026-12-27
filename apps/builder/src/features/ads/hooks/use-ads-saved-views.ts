import {
  DEFAULT_SAVED_VIEWS_PER_PAGE,
  type SaveViewInput,
} from "@chatbotx.io/business/ads-saved-view/schema"
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { savedViewErrorKey } from "../lib/saved-view-errors"

/** The saved views of the Campaigns tab, a page at a time, and the two ways to change them. */
export function useAdsSavedViews(workspaceId: string) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const query = useInfiniteQuery({
    ...orpc.adsAPI.listSavedViews.infiniteOptions({
      input: (page: number) => ({
        workspaceId,
        page,
        perPage: DEFAULT_SAVED_VIEWS_PER_PAGE,
      }),
      initialPageParam: 1,
      getNextPageParam: (last) =>
        last.page * last.perPage < last.total ? last.page + 1 : undefined,
    }),
    retry: 1,
  })
  // On the mutations themselves, not on each `mutate` call: a call's callbacks
  // are dropped when the tab is left before the answer, and the list must be read
  // again anyway (a refused change usually means it was out of date).
  const mutationCallbacks = {
    onError: (error: unknown) => toast.error(t(savedViewErrorKey(error))),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: orpc.adsAPI.listSavedViews.key(),
      }),
  }
  const saveMutation = useMutation(
    orpc.adsAPI.saveView.mutationOptions(mutationCallbacks),
  )
  const deleteMutation = useMutation(
    orpc.adsAPI.deleteSavedView.mutationOptions(mutationCallbacks),
  )
  const afterSuccess = (successKey: string, onDone?: () => void) => ({
    onSuccess: () => {
      toast.success(t(successKey))
      onDone?.()
    },
  })
  return {
    query,
    views: query.data?.pages.flatMap((page) => page.data) ?? [],
    total: query.data?.pages.at(-1)?.total ?? 0,
    isSaving: saveMutation.isPending,
    isDeleting: deleteMutation.isPending,
    /** Creates a view, or changes `change.id`; says `successKey` and calls `onDone` once it is saved. */
    save: (change: SaveViewInput, successKey: string, onDone?: () => void) =>
      saveMutation.mutate(
        { workspaceId, ...change },
        afterSuccess(successKey, onDone),
      ),
    remove: (id: string, onDone?: () => void) =>
      deleteMutation.mutate(
        { workspaceId, id },
        afterSuccess("ads.campaigns.views.deleted", onDone),
      ),
  }
}

export type AdsSavedViews = ReturnType<typeof useAdsSavedViews>
