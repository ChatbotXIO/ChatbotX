import { useMutation, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"

/**
 * The delete and the duplicate of one object. Whatever the answer (done,
 * refused or not confirmed) the Campaigns lists and the history are read again:
 * the copy under them is what the network shows now (TanStack invariant 21).
 */
export function useAdsEntityStructure() {
  const queryClient = useQueryClient()
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({
        queryKey: orpc.adsAPI.listCampaignTree.key(),
      }),
      queryClient.invalidateQueries({
        queryKey: orpc.adsAPI.listChanges.key(),
      }),
    ])
  const previewDelete = useMutation(
    orpc.adsAPI.previewDeleteEntity.mutationOptions(),
  )
  const remove = useMutation(
    orpc.adsAPI.deleteEntity.mutationOptions({ onSettled: invalidate }),
  )
  const duplicate = useMutation(
    orpc.adsAPI.duplicateEntity.mutationOptions({ onSettled: invalidate }),
  )
  return { previewDelete, remove, duplicate }
}
