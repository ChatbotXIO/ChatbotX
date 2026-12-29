import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { leadErrorKey } from "../lib/lead-view"

/** Status and value changes of a lead: every success refreshes the list and the open lead (the query cache is not touched by a router refresh). */
export function useAdsLeadMutations(workspaceId: string) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const onSettled = () =>
    queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
  const onError = (error: unknown) => toast.error(t(leadErrorKey(error)))
  const setStatus = useMutation(
    orpc.adsAPI.setLeadStatus.mutationOptions({ onSettled, onError }),
  )
  const setValue = useMutation(
    orpc.adsAPI.setLeadValue.mutationOptions({
      onSettled,
      onError,
      onSuccess: () => toast.success(t("ads.leads.sheet.valueSaved")),
    }),
  )
  return {
    changeStatus: (input: {
      leadId: string
      status: Parameters<typeof setStatus.mutate>[0]["status"]
      version: number
    }) =>
      setStatus.mutate({
        workspaceId,
        leadId: input.leadId,
        status: input.status,
        expectedVersion: input.version,
      }),
    changeValue: (input: {
      leadId: string
      value: string | null
      currency: string | null
      version: number
    }) =>
      setValue.mutate({
        workspaceId,
        leadId: input.leadId,
        value: input.value,
        currency: input.currency,
        expectedVersion: input.version,
      }),
    isChanging: setStatus.isPending || setValue.isPending,
    isSettingValue: setValue.isPending,
  }
}
