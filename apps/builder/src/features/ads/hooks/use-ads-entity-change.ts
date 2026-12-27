import type { CampaignTreeRow } from "@chatbotx.io/business/ads-campaign-tree/schema"
import type { EntityChange } from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/** The object a change is for, as `ads.updateEntity` names it. */
export const entityTargetOf = (
  workspaceId: string,
  row: Pick<CampaignTreeRow, "level" | "network" | "key">,
) => ({
  workspaceId,
  network: row.network,
  level: row.level,
  id: row.key,
})

export type EntityTarget = ReturnType<typeof entityTargetOf>

/**
 * The preview and the change of one object. Whatever the answer (changed,
 * refused or not confirmed) the Campaigns lists and the history are read again: the copy
 * under them is what the network shows now (TanStack invariant 21).
 */
export function useAdsEntityChange() {
  const queryClient = useQueryClient()
  const preview = useMutation(orpc.adsAPI.previewChange.mutationOptions())
  const update = useMutation(
    orpc.adsAPI.updateEntity.mutationOptions({
      onSettled: () =>
        Promise.all([
          queryClient.invalidateQueries({
            queryKey: orpc.adsAPI.listCampaignTree.key(),
          }),
          queryClient.invalidateQueries({
            queryKey: orpc.adsAPI.listChanges.key(),
          }),
        ]),
    }),
  )
  return {
    preview: (target: EntityTarget, change: EntityChange) =>
      preview.mutateAsync({ ...target, change }),
    update: update.mutateAsync,
    isPreviewing: preview.isPending,
    isUpdating: update.isPending,
  }
}
