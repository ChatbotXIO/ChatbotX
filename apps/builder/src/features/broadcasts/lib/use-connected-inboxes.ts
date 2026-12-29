import type { ChannelType } from "@chatbotx.io/database/partials"
import { inboxStatuses } from "@chatbotx.io/utils/conversation"
import { useMemo } from "react"
import { useInboxList } from "@/features/inboxes/provider/inbox-hook"

/** The connected inboxes of a channel: the Pages a broadcast can send from. */
export function useConnectedInboxes(channel: ChannelType) {
  const inboxes = useInboxList()
  return useMemo(
    () =>
      inboxes.filter(
        (inbox) =>
          inbox.channel === channel &&
          inbox.status === inboxStatuses.enum.connected,
      ),
    [inboxes, channel],
  )
}
