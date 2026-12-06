import { useQueries } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useWorkspaceId } from "@/hooks/routing"
import { orpc } from "@/lib/orpc/query"
import type { DestinationPick } from "../components/destination-search-list"
import { describeDestination } from "../lib/destination-label"
import { isDestinationNotFound } from "../lib/event-errors"

const MAX_DESTINATION_RETRIES = 3

/**
 * The names of the selected destinations, whether or not they are on the page the
 * picker loaded (a `?destination=` link names them by key). Each key is the drawer's
 * own cached read, so a name read once is never read again; the selection is capped
 * (50 in the Overview filter), so no multi-key read is needed. A destination that no
 * longer exists reads as removed.
 */
export function useSelectedDestinationPicks(keys: string[]): DestinationPick[] {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const reads = useQueries({
    queries: keys.map((destinationKey) =>
      orpc.conversionsAPI.getDestination.queryOptions({
        input: { workspaceId, destinationKey },
        enabled: Boolean(workspaceId),
        retry: (failureCount, error) =>
          !isDestinationNotFound(error) &&
          failureCount < MAX_DESTINATION_RETRIES,
      }),
    ),
  })
  return keys.map((key, index) => {
    const read = reads[index]
    if (read?.data) {
      return { key, label: describeDestination(t, read.data) }
    }
    if (isDestinationNotFound(read?.error)) {
      return { key, label: t("conversions.events.destinationRemoved") }
    }
    return {
      key,
      label: read?.isError
        ? t("conversions.error.loadFailed")
        : t("actions.loading"),
    }
  })
}
