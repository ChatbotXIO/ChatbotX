import type { StageChangeInput } from "@chatbotx.io/business/ads-entity-management/approval-schema"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { orpc } from "@/lib/orpc/query"
import { entityCodeOfStageRefusal } from "../lib/ads-approvals"

/**
 * The step after a direct call was refused `approvalRequired`: the same input
 * is sent for approval, so the person's click is never lost. The answer the
 * dialogs read keeps the `approvalRequired` code when the change is waiting
 * (their words say so), and carries the reason when staging itself was refused.
 */
export function useAdsStageChange() {
  const queryClient = useQueryClient()
  const stage = useMutation(
    orpc.adsAPI.stageChange.mutationOptions({
      onSettled: () =>
        queryClient.invalidateQueries({
          queryKey: orpc.adsAPI.listStagedChanges.key(),
        }),
    }),
  )
  /** The code a refused direct call ends with: `approvalRequired` when it is now waiting, else why it is not. */
  const stageCode = async (
    workspaceId: string,
    change: StageChangeInput,
  ): Promise<
    "approvalRequired" | ReturnType<typeof entityCodeOfStageRefusal>
  > => {
    const staged = await stage.mutateAsync({ workspaceId, ...change })
    return staged.refused === null
      ? "approvalRequired"
      : entityCodeOfStageRefusal(staged.refused)
  }
  return { stageCode, isStaging: stage.isPending }
}
