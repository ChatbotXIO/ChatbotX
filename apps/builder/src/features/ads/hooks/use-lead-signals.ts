import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { leadErrorKey } from "../lib/lead-view"

const SIGNAL_POLL_MS = 15_000
const IN_FLIGHT: ReadonlySet<string> = new Set([
  "pending",
  "claimed",
  "handedOff",
])

/** The signals of one lead and how its ad account is set up. */
export const useLeadSignals = (workspaceId: string, leadId: string) =>
  useQuery({
    ...orpc.adsAPI.listLeadSignals.queryOptions({
      input: { workspaceId, leadId, limit: 20 },
    }),
    // A signal that is still on its way changes without anyone touching the sheet.
    refetchInterval: (query) =>
      query.state.data?.items.some(({ state }) => IN_FLIGHT.has(state))
        ? SIGNAL_POLL_MS
        : false,
  })

export const useLeadSignalDestinations = (workspaceId: string) =>
  useQuery(
    orpc.adsAPI.listLeadSignalDestinations.queryOptions({
      input: { workspaceId },
    }),
  )

/** Every success refreshes what the ads API serves (a router refresh does not touch the query cache). */
export function useLeadSignalMutations(workspaceId: string) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const onSettled = () =>
    queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
  const onError = (error: unknown) => toast.error(t(leadErrorKey(error)))
  const retry = useMutation(
    orpc.adsAPI.retryLeadSignal.mutationOptions({
      onSettled,
      onError,
      onSuccess: () => toast.success(t("ads.leadSignals.sheet.retried")),
    }),
  )
  const save = useMutation(
    orpc.adsAPI.setLeadSignalDestination.mutationOptions({
      onSettled,
      onError,
      onSuccess: () => toast.success(t("ads.leadSignals.destinations.saved")),
    }),
  )
  const test = useMutation(
    orpc.adsAPI.testLeadSignalDestination.mutationOptions({ onError }),
  )
  return {
    retry: (signalId: string) => retry.mutate({ workspaceId, signalId }),
    isRetrying: retry.isPending,
    save: save.mutate,
    isSaving: save.isPending,
    test: test.mutate,
    isTesting: test.isPending,
    testResult: test.data,
    resetTest: test.reset,
  }
}
