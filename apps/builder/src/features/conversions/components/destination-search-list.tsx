"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@chatbotx.io/ui/components/ui/command"
import { Check } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { InboxPageAvatar } from "@/features/inboxes/components/inbox-page-avatar"
import { useInboxAvatars } from "@/features/inboxes/hooks/use-inbox-avatars"
import { useWorkspaceId } from "@/hooks/routing"
import type { DestinationOptions } from "../hooks/use-destination-options"
import { describeDestination } from "../lib/destination-label"

export type DestinationPick = { key: string; label: string }

type DestinationSearchListProps = {
  options: DestinationOptions
  isSelected: (destinationKey: string) => boolean
  onPick: (destination: DestinationPick) => void
  /** A first row that is no destination (the filter's "All destinations"). */
  leading?: ReactNode
  /** Rows the member cannot take (a full batch). */
  isDisabled?: (destinationKey: string) => boolean
}

/**
 * The searchable, paged list of destinations inside a picker's popover: the
 * search box asks the server, the last row loads the next page. Shared by the
 * single and the multiple picker, so both read the same way.
 */
export function DestinationSearchList({
  options,
  isSelected,
  onPick,
  leading,
  isDisabled,
}: DestinationSearchListProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const { list } = options
  const avatarByInbox = useInboxAvatars(
    workspaceId,
    options.items.flatMap((item) => (item.inboxId ? [item.inboxId] : [])),
  )

  return (
    <Command
      onValueChange={options.setHighlighted}
      shouldFilter={false}
      value={options.highlighted}
    >
      <CommandInput
        onValueChange={options.setKeyword}
        placeholder={t("actions.search")}
        value={options.keyword}
      />
      <CommandList>
        {list.isError ? (
          <div
            className="flex flex-col items-center gap-2 p-4 text-center text-sm"
            role="alert"
          >
            <p className="text-muted-foreground">
              {t("conversions.error.loadFailed")}
            </p>
            <Button
              onClick={() => list.refetch()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.retry")}
            </Button>
          </div>
        ) : (
          <CommandEmpty>
            {list.isPending ? t("actions.loading") : t("actions.noRecordFound")}
          </CommandEmpty>
        )}
        <CommandGroup>
          {leading}
          {options.items.map((item) => {
            const label = describeDestination(t, item)
            const selected = isSelected(item.destinationKey)
            return (
              <CommandItem
                disabled={isDisabled?.(item.destinationKey) ?? false}
                key={item.destinationKey}
                onSelect={() => onPick({ key: item.destinationKey, label })}
                value={item.destinationKey}
              >
                {item.channel ? (
                  <InboxPageAvatar
                    avatar={
                      item.inboxId
                        ? (avatarByInbox.get(item.inboxId)?.avatar ?? null)
                        : null
                    }
                    channel={item.channel}
                  />
                ) : null}
                <span className="flex-1 truncate">{label}</span>
                <Check
                  className={
                    selected
                      ? "ms-auto size-4 opacity-100"
                      : "ms-auto size-4 opacity-0"
                  }
                />
              </CommandItem>
            )
          })}
          {list.hasNextPage ? (
            <CommandItem
              disabled={list.isFetchingNextPage}
              onSelect={() => list.fetchNextPage()}
              value="load-more"
            >
              <span className="flex-1 text-center text-muted-foreground">
                {t("actions.loadMore")}
              </span>
            </CommandItem>
          ) : null}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}
