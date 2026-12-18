"use client"

import type { ChannelType } from "@chatbotx.io/database/partials"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { MultiSelect } from "@chatbotx.io/ui/components/ui/sersavan/multi-select"
import { useTranslations } from "next-intl"
import { useId, useMemo } from "react"
import { useInboxPicker } from "@/features/inboxes/hooks/use-inbox-picker"
import {
  useInboxListState,
  useInvalidateInboxes,
} from "@/features/inboxes/provider/inbox-hook"
import { setInboxIds } from "../../lib/filter-by-changes"
import { hasRestrictedChannel, MAX_FILTER_INBOXES } from "../../schema/query"
import { LimitHint, type PanelProps } from "./filter-rows"

/**
 * The funnel's Inbox field, under Channel, built like its Status field: the
 * inboxes of the chosen channel (every inbox under all channels), each with
 * its page picture and channel. A chosen inbox stays listed after the channel
 * changes, and a chosen one that was removed is listed as such, so either can
 * still be unticked.
 */
export function InboxSection({
  channel,
  filters,
  onChange,
}: PanelProps & { channel: ChannelType | undefined }) {
  const t = useTranslations()
  const fieldId = useId()
  const retry = useInvalidateInboxes()
  const { inboxes, status } = useInboxListState()
  const chosen = filters.inboxIds ?? []
  const listed = useMemo(
    () =>
      inboxes.filter(
        (inbox) =>
          !hasRestrictedChannel({ channel }) ||
          inbox.channel === channel ||
          filters.inboxIds?.includes(inbox.id),
      ),
    [inboxes, channel, filters.inboxIds],
  )
  const { options: pickerOptions, ...paging } = useInboxPicker({
    inboxes: listed,
    chosenIds: chosen,
    // "…" until the list loads, then the inbox was deleted since.
    unknownLabel:
      status === "success" ? t("inboxFilters.filterBy.inboxRemoved") : "…",
  })
  const isAtLimit = chosen.length >= MAX_FILTER_INBOXES
  const options = pickerOptions.map((option) => ({
    ...option,
    disabled: isAtLimit && !chosen.includes(option.value),
  }))
  const isSelectAllOverLimit =
    new Set([...chosen, ...pickerOptions.map((option) => option.value)]).size >
    MAX_FILTER_INBOXES

  return (
    <div className="grid gap-2">
      <Label htmlFor={fieldId}>{t("fields.inbox.label")}</Label>
      <MultiSelect
        defaultValue={chosen}
        emptyIndicator={
          status === "error" ? (
            <button className="text-sm underline" onClick={retry} type="button">
              {t("states.error")}: {t("actions.retry")}
            </button>
          ) : undefined
        }
        hideSelectAll={isSelectAllOverLimit}
        id={fieldId}
        modalPopover
        onValueChange={(inboxIds) => onChange(setInboxIds(filters, inboxIds))}
        options={options}
        {...paging}
        placeholder={
          status === "pending"
            ? t("actions.loading")
            : t("inboxFilters.rail.optionAll")
        }
      />
      {isAtLimit && <LimitHint max={MAX_FILTER_INBOXES} />}
    </div>
  )
}
