"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { DestinationPick } from "./destination-search-list"

/** The chosen destinations as removable chips, so a choice stays visible whatever the list shows. */
export function DestinationChips({
  items,
  onRemove,
  disabled,
}: {
  items: DestinationPick[]
  onRemove: (key: string) => void
  disabled?: boolean
}) {
  const t = useTranslations()
  if (items.length === 0) {
    return null
  }
  return (
    <ul className="flex flex-wrap gap-1.5">
      {items.map((destination) => (
        <li key={destination.key}>
          <Badge className="gap-1 pe-1" variant="secondary">
            <span className="max-w-56 truncate">{destination.label}</span>
            <button
              aria-label={t("actions.remove")}
              className="rounded-full p-0.5 hover:bg-background/60"
              disabled={disabled}
              onClick={() => onRemove(destination.key)}
              type="button"
            >
              <XIcon aria-hidden="true" className="size-3" />
            </button>
          </Badge>
        </li>
      ))}
    </ul>
  )
}
