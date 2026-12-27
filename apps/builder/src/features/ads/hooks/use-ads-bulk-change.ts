import { useMutation, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/**
 * The preview and the apply of a bulk change. Whatever the answer (changed,
 * refused or not confirmed) the report, the Campaigns lists and the history are
 * read again: the copy under them is what the network shows now (TanStack
 * invariant 21).
 */
export function useAdsBulkChange() {
  const queryClient = useQueryClient()
  const preview = useMutation(orpc.adsAPI.previewBulkChange.mutationOptions())
  const apply = useMutation(
    orpc.adsAPI.bulkUpdateEntities.mutationOptions({
      onSettled: () =>
        Promise.all([
          queryClient.invalidateQueries({
            queryKey: orpc.adsAPI.getAttributedAds.key(),
          }),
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
    preview: preview.mutateAsync,
    apply: apply.mutateAsync,
    isPreviewing: preview.isPending,
    isApplying: apply.isPending,
  }
}
