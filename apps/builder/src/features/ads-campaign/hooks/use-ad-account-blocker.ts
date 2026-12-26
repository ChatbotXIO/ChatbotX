import type {
  AdAccountBlocker,
  MessagingAdChannel,
} from "@chatbotx.io/database/partials"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { client } from "@/lib/orpc/orpc"
import { orpc } from "@/lib/orpc/query"

type AdAccountRef = {
  workspaceId: string
  channel: MessagingAdChannel
  integrationId: string
  /** Empty until the seller picks one. */
  adAccountId: string
}

/**
 * Why the picked ad account cannot run a new ad (null when it can, or while
 * unknown) with the details query, plus a fresh re-read for after the seller fixed it in Meta.
 */
export function useAdAccountBlocker(account: AdAccountRef, isEnabled = true) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const details = useQuery(
    orpc.adsCampaignAPI.getAdAccountDetails.queryOptions({
      input: account,
      enabled: isEnabled && Boolean(account.adAccountId),
    }),
  )
  // The account is a variable of the call, not read at completion: an answer
  // for account A that lands after the seller picked B belongs to A's entry.
  const recheck = useMutation({
    mutationFn: (ref: AdAccountRef) =>
      client.adsCampaignAPI.getAdAccountDetails({ ...ref, refresh: true }),
    onSuccess: (fresh, ref) => {
      queryClient.setQueryData(
        orpc.adsCampaignAPI.getAdAccountDetails.queryKey({ input: ref }),
        fresh,
      )
    },
    // A failed re-read must not look like the old warning confirmed again.
    onError: () => toast.error(t("adsCampaign.accountBlocker.recheckFailed")),
  })
  return {
    details,
    blocker: details.data?.blocker ?? null,
    recheck: () => recheck.mutate(account),
    /**
     * The server refused a create for this reason: show it at once and keep it
     * until a re-read succeeds, so Create cannot be pressed again meanwhile.
     */
    reportBlocker: (blocker: AdAccountBlocker) => {
      queryClient.setQueryData(
        orpc.adsCampaignAPI.getAdAccountDetails.queryKey({ input: account }),
        (previous) => (previous ? { ...previous, blocker } : previous),
      )
      recheck.mutate(account)
    },
    isRechecking:
      recheck.isPending &&
      recheck.variables?.adAccountId === account.adAccountId,
  }
}
