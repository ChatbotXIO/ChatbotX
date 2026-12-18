"use client"

import { MultiSelectField } from "@chatbotx.io/ui/components/form/multi-select-field"
import type { SelectOption } from "@chatbotx.io/ui/components/form/select-field"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { useWatch } from "react-hook-form"
import { useInboxPicker } from "@/features/inboxes/hooks/use-inbox-picker"
import { useInboxListState } from "@/features/inboxes/provider/inbox-hook"

/**
 * The Inbox condition's picker: the inboxes the field offers (already
 * narrowed to the chosen channel) plus the ones already chosen, each with its
 * page picture and channel, like the inbox's own Inbox filter.
 */
export const InboxValueField = ({ options }: { options: SelectOption[] }) => {
  const t = useTranslations()
  const { inboxes, status } = useInboxListState()
  const value: unknown = useWatch({ name: "value" })
  const chosenIds = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : []
  // Keyed by the ids: the options and the watched value are new arrays on every render.
  const offeredKey = options.map((option) => option.value).join(",")
  const chosenKey = chosenIds.join(",")
  const candidates = useMemo(() => {
    const ids = new Set([...offeredKey.split(","), ...chosenKey.split(",")])
    return inboxes.filter((inbox) => ids.has(inbox.id))
  }, [inboxes, offeredKey, chosenKey])
  const picker = useInboxPicker({
    inboxes: candidates,
    chosenIds,
    unknownLabel:
      status === "success" ? t("inboxFilters.filterBy.inboxRemoved") : "…",
  })
  return <MultiSelectField name="value" {...picker} />
}
