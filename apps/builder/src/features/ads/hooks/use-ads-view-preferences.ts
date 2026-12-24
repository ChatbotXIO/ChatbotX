"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import {
  type AdsColumnId,
  type OverviewCardId,
  resolveColumns,
  resolveOverviewCards,
} from "../lib/ads-columns"

type Preferences = Awaited<
  ReturnType<typeof orpc.adsAPI.getViewPreferences.call>
>
type Patch = Partial<Preferences>

/**
 * The member's own Ads view in this workspace, saved on the server: the
 * report columns and the Overview cards. Ids the registry no longer knows are
 * dropped on read; null (never saved, or Reset) is the default. A change shows
 * at once and is saved; a failed save goes back and says so.
 */
export function useAdsViewPreferences(workspaceId: string) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const queryKey = orpc.adsAPI.getViewPreferences.queryKey({
    input: { workspaceId },
  })
  const query = useQuery(
    orpc.adsAPI.getViewPreferences.queryOptions({ input: { workspaceId } }),
  )
  // Saves of one workspace go out one after the other, in order: an older
  // request can never land after a newer one and overwrite it.
  const scopeId = `ads-view-preferences:${workspaceId}`
  const isLastPending = () =>
    queryClient.isMutating({
      predicate: (mutation) => mutation.options.scope?.id === scopeId,
    }) <= 1
  const mutation = useMutation(
    orpc.adsAPI.updateViewPreferences.mutationOptions({
      scope: { id: scopeId },
      onMutate: async (patch) => {
        await queryClient.cancelQueries({ queryKey })
        const previous = queryClient.getQueryData<Preferences>(queryKey)
        queryClient.setQueryData<Preferences>(queryKey, (current) => ({
          columns: null,
          overviewCards: null,
          ...current,
          ...(patch.columns === undefined ? {} : { columns: patch.columns }),
          ...(patch.overviewCards === undefined
            ? {}
            : { overviewCards: patch.overviewCards }),
        }))
        return { previous }
      },
      onError: (_error, _patch, context) => {
        // A newer change still waiting keeps showing; the refetch after it settles.
        if (isLastPending()) {
          queryClient.setQueryData(queryKey, context?.previous)
        }
        toast.error(t("ads.viewPreferences.saveError"))
      },
      // Read the server's view only once the last pending save is done, so
      // an earlier answer never replaces a newer choice on screen.
      onSettled: () =>
        isLastPending()
          ? queryClient.invalidateQueries({
              queryKey: orpc.adsAPI.getViewPreferences.key(),
            })
          : undefined,
    }),
  )
  const save = (patch: Patch) => mutation.mutate({ workspaceId, ...patch })

  return {
    /** False until the saved view is read (or failed to read: then the defaults). */
    isReady: !query.isPending,
    columns: resolveColumns(query.data?.columns),
    overviewCards: resolveOverviewCards(query.data?.overviewCards),
    /** null = back to the default columns. */
    saveColumns: (visible: readonly AdsColumnId[] | null) =>
      save({ columns: visible ? { version: 1, visible: [...visible] } : null }),
    /** null = back to the default cards. */
    saveOverviewCards: (visible: readonly OverviewCardId[] | null) =>
      save({
        overviewCards: visible ? { version: 1, visible: [...visible] } : null,
      }),
  }
}
