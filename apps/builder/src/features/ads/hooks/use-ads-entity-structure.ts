import { useMutation, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"
import { useAdsStageChange } from "./use-ads-stage-change"

/**
 * The delete and the duplicate of one object. Whatever the answer (done,
 * refused or not confirmed) the Campaigns lists and the history are read again:
 * the copy under them is what the network shows now (TanStack invariant 21).
 */
export function useAdsEntityStructure() {
  const queryClient = useQueryClient()
  const { stageCode } = useAdsStageChange()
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
  const removeNow = useMutation(
    orpc.adsAPI.deleteEntity.mutationOptions({ onSettled: invalidate }),
  )
  // A delete the workspace requires approval for is refused `approvalRequired`: it is sent for approval with the same input.
  const remove = {
    ...removeNow,
    mutateAsync: async (input: Parameters<typeof removeNow.mutateAsync>[0]) => {
      const answer = await removeNow.mutateAsync(input)
      if (answer.result.code !== "approvalRequired") {
        return answer
      }
      const { workspaceId, idempotencyKey: _key, ...rest } = input
      return {
        result: {
          ...answer.result,
          code: await stageCode(workspaceId, {
            operation: "deleteEntity",
            input: rest,
          }),
        },
      }
    },
  }
  const duplicate = useMutation(
    orpc.adsAPI.duplicateEntity.mutationOptions({ onSettled: invalidate }),
  )
  return { previewDelete, remove, duplicate }
}
