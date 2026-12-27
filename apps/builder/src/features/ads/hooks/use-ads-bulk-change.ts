import { useMutation, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"
import { useAdsStageChange } from "./use-ads-stage-change"

/**
 * The preview and the apply of a bulk change. Whatever the answer (changed,
 * refused or not confirmed) the report, the Campaigns lists and the history are
 * read again: the copy under them is what the network shows now (TanStack
 * invariant 21).
 */
export function useAdsBulkChange() {
  const queryClient = useQueryClient()
  const { stageCode } = useAdsStageChange()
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
    // A bulk change the workspace requires approval for is refused whole: it is sent for approval with the same rows.
    apply: async (input: Parameters<typeof apply.mutateAsync>[0]) => {
      const answer = await apply.mutateAsync(input)
      if (!answer.results.some((row) => row.code === "approvalRequired")) {
        return answer
      }
      const { workspaceId, idempotencyKey: _key, ...rest } = input
      const code = await stageCode(workspaceId, {
        operation: "bulkUpdateEntities",
        input: rest,
      })
      return {
        results: answer.results.map((row) => ({ ...row, code })),
      }
    },
    isPreviewing: preview.isPending,
    isApplying: apply.isPending,
  }
}
