"use client"

import { type ChannelType, channelTypes } from "@chatbotx.io/database/partials"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { FilterIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { useChatStore } from "../../chat/store/chat-store-provider"
import {
  useCanFilterByContactInfo,
  useConversationFilterUrl,
  useHasStore,
} from "../hooks/use-conversation-filter-url"
import { addInboxId } from "../lib/filter-by-changes"
import { hasRestrictedChannel, MAX_FILTER_INBOXES } from "../schema/query"

type ShortcutInbox = { id: string; name: string; channel: ChannelType }

/**
 * "Filter conversations from this inbox": adds the inbox to the funnel's Inbox
 * field and never drops one already chosen. When other inboxes are chosen it
 * asks first, so the list does not widen behind the member's back. When the
 * list is narrowed to another channel, that channel would match nothing next
 * to this inbox, so the funnel's Channel goes back to every channel.
 *
 * The confirm dialog is returned to be rendered once by the caller, outside
 * any popover: a dialog mounted inside a popover is torn down when the
 * popover closes on the dialog's own click.
 */
export function useInboxFilterShortcut() {
  const t = useTranslations()
  const [urlFilters, setUrlFilters] = useConversationFilterUrl({
    canFilterByContactInfo: useCanFilterByContactInfo(),
    hasStore: useHasStore(),
  })
  // Kept after the dialog closes, so its text does not empty while it fades.
  const [pending, setPending] = useState<ShortcutInbox | null>(null)
  const [isConfirmOpen, setIsConfirmOpen] = useState(false)
  const listChannel = useChatStore((state) => state.filters.channel)
  const requestFunnelChannel = useChatStore(
    (state) => state.requestFunnelChannel,
  )
  const chosen = urlFilters.inboxIds ?? []

  // The list's channel would match nothing next to this inbox.
  const isOutsideListChannel = (inbox: ShortcutInbox) =>
    hasRestrictedChannel({ channel: listChannel }) &&
    listChannel !== inbox.channel

  // Applied to the URL as it is when written (it may have changed while the
  // dialog was open); `addInboxId` keeps that bounded and idempotent.
  const addInbox = (inbox: ShortcutInbox) => {
    if (isOutsideListChannel(inbox)) {
      requestFunnelChannel(channelTypes.enum.omnichannel)
    }
    setUrlFilters((current) => addInboxId(current, inbox.id))
  }

  const filterByInbox = (inbox: ShortcutInbox) => {
    const isChosen = chosen.includes(inbox.id)
    // Chosen but hidden by another channel: switching the channel shows it.
    if (isChosen && !isOutsideListChannel(inbox)) {
      toast.info(t("inboxFilters.inboxShortcut.alreadyApplied"))
      return
    }
    if (!isChosen && chosen.length >= MAX_FILTER_INBOXES) {
      toast.error(
        t("inboxFilters.inboxShortcut.limitReached", {
          max: MAX_FILTER_INBOXES,
        }),
      )
      return
    }
    if (!isChosen && chosen.length > 0) {
      setPending(inbox)
      setIsConfirmOpen(true)
      return
    }
    addInbox(inbox)
  }

  const confirmDialog = (
    <AlertDialog onOpenChange={setIsConfirmOpen} open={isConfirmOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("inboxFilters.inboxShortcut.confirmTitle")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("inboxFilters.inboxShortcut.confirmDescription", {
              count: chosen.length,
              name: pending?.name ?? "",
            })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
          <Button
            onClick={() => {
              if (pending) {
                addInbox(pending)
              }
              setIsConfirmOpen(false)
            }}
            type="button"
          >
            {t("inboxFilters.inboxShortcut.confirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  return { filterByInbox, confirmDialog }
}

/** The small funnel shown next to a page's channel name. */
export function InboxFilterButton({
  inboxName,
  onClick,
}: {
  inboxName: string
  onClick: () => void
}) {
  const t = useTranslations()
  const label = t("inboxFilters.inboxShortcut.label")
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            // Named after its page: "+N" lists several of these together.
            aria-label={`${label}: ${inboxName}`}
            className="size-4 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
            onClick={onClick}
            size="icon"
            type="button"
            variant="ghost"
          />
        }
      >
        <FilterIcon aria-hidden className="size-3" />
      </TooltipTrigger>
      {/* The trigger is tiny: at the default offset the tooltip's arrow
       * covers it, and the click that follows the hover lands on the arrow. */}
      <TooltipContent side="bottom" sideOffset={10}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
