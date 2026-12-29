"use client"

import type { ChannelType } from "@chatbotx.io/database/partials"
import { MultiSelectField } from "@chatbotx.io/ui/components/form/multi-select-field"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { resolveBroadcastInboxLabelKey } from "../lib/broadcast-inbox-label"
import { useConnectedInboxes } from "../lib/use-connected-inboxes"

type BroadcastInboxMultiSelectProps = {
  channel: ChannelType
  /** Form path of the selected inbox ids. */
  name?: string
}

/** Picks the pages (inboxes) a broadcast sends from, limited to one channel. */
export function BroadcastInboxMultiSelect({
  channel,
  name = "inboxIds",
}: BroadcastInboxMultiSelectProps) {
  const t = useTranslations()
  const connected = useConnectedInboxes(channel)

  const options = useMemo(
    () => connected.map((inbox) => ({ label: inbox.name, value: inbox.id })),
    [connected],
  )

  return (
    <MultiSelectField
      label={t(resolveBroadcastInboxLabelKey(channel))}
      name={name}
      options={options}
      placeholder={t("actions.pleaseSelect")}
      required={true}
    />
  )
}
