"use client"

import { type ChannelType, channelTypes } from "@chatbotx.io/database/partials"
import type {
  MultiSelectOption,
  MultiSelectProps,
} from "@chatbotx.io/ui/components/ui/sersavan/multi-select"
import { useTranslations } from "next-intl"
import { useCallback, useMemo, useState } from "react"
import { useWorkspaceId } from "@/hooks/routing"
import { INBOX_ICON_CONFIG } from "../components/inbox-icon"
import { InboxPageAvatar } from "../components/inbox-page-avatar"
import { MAX_INBOX_AVATAR_IDS } from "../schema/action"
import { useInboxAvatars } from "./use-inbox-avatars"

/** Inboxes shown per page of the picker: one page is one page-picture request. */
export const INBOX_PICKER_PAGE_SIZE = MAX_INBOX_AVATAR_IDS

/** As the inbox list returns it: `channel` is a plain string there. */
type PickableInbox = { id: string; name: string; channel: string }

/** An inbox as a picker row: its name, its channel's name (two pages may share a name) and the page picture. */
type InboxPickerOption = Required<
  Pick<MultiSelectOption, "label" | "value" | "description" | "icon">
>

type InboxPickerInput = {
  /** Every inbox the picker may offer, the chosen ones included. Pass a memoized list. */
  inboxes: readonly PickableInbox[]
  chosenIds: readonly string[]
  /** The chip name of a chosen inbox missing from `inboxes`: removed since, or not loaded yet. */
  unknownLabel: string
}

/** The multi-select props the picker owns: its rows, its own search and its paging. */
type InboxPicker = Required<
  Pick<MultiSelectProps, "serverSearch" | "onSearchValueChange" | "onReachEnd">
> & { options: MultiSelectOption[] }

const pageAvatarIcon = (
  avatar: string | null,
  channel: ChannelType,
): InboxPickerOption["icon"] => {
  // Sized like any option icon, so a chip keeps its height and its remove
  // button stays in line; the row names the channel, so no corner mark.
  const PageAvatar = ({ className }: { className?: string }) => (
    <InboxPageAvatar
      avatar={avatar}
      channel={channel}
      className={className}
      hasChannelMark={false}
    />
  )
  return PageAvatar
}

/**
 * A multi-select of the given inboxes, each with its page picture and channel,
 * shown a page at a time: scrolling to the end shows the next page, and the
 * search looks through every inbox. The chosen inboxes are always listed
 * first, so each keeps its chip and can be unticked, one missing from the list
 * under `unknownLabel`. Since "Select all" ticks the options shown, it ticks
 * the pages loaded so far.
 *
 * The pictures are read once for the whole list, not per page: the reads are
 * grouped by sorted id, so growing the set page by page would read the
 * earlier groups again.
 */
export function useInboxPicker({
  inboxes,
  chosenIds,
  unknownLabel,
}: InboxPickerInput): InboxPicker {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const [search, setSearch] = useState("")
  const [shownCount, setShownCount] = useState(INBOX_PICKER_PAGE_SIZE)
  const inboxIds = useMemo(() => inboxes.map((inbox) => inbox.id), [inboxes])
  const avatars = useInboxAvatars(workspaceId, inboxIds)

  const allOptions = useMemo(
    () =>
      inboxes.map((inbox): InboxPickerOption => {
        const channel =
          channelTypes.safeParse(inbox.channel).data ??
          channelTypes.enum.omnichannel
        return {
          value: inbox.id,
          label: inbox.name,
          description: t(INBOX_ICON_CONFIG[channel].defaultLabelKey),
          icon: pageAvatarIcon(avatars.get(inbox.id)?.avatar ?? null, channel),
        }
      }),
    [inboxes, avatars, t],
  )

  const query = search.trim().toLowerCase()
  const matching = query
    ? allOptions.filter((option) => option.label.toLowerCase().includes(query))
    : allOptions
  const chosen = new Set(chosenIds)
  const known = new Set(inboxIds)
  const options: MultiSelectOption[] = [
    ...chosenIds
      .filter((id) => !known.has(id))
      .map((id) => ({ value: id, label: unknownLabel })),
    ...allOptions.filter((option) => chosen.has(option.value)),
    ...matching
      .filter((option) => !chosen.has(option.value))
      .slice(0, shownCount),
  ]

  // Stable: the shared multi-select re-runs its closed-popover effect, which
  // calls this, whenever the function changes.
  const onSearchValueChange = useCallback((value: string) => {
    setSearch(value)
    setShownCount(INBOX_PICKER_PAGE_SIZE)
  }, [])
  const matchingCount = matching.length
  const onReachEnd = useCallback(() => {
    setShownCount((count) =>
      count < matchingCount ? count + INBOX_PICKER_PAGE_SIZE : count,
    )
  }, [matchingCount])

  return { options, serverSearch: true, onSearchValueChange, onReachEnd }
}
