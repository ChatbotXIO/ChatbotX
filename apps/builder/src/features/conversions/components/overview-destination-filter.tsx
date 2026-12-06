"use client"

import { MAX_OVERVIEW_DESTINATIONS } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { ChevronsUpDownIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useDestinationOptions } from "../hooks/use-destination-options"
import { useSelectedDestinationPicks } from "../hooks/use-selected-destination-picks"
import { DestinationChips } from "./destination-chips"
import { DestinationSearchList } from "./destination-search-list"

/** The list of the open popover: nothing is read until the popover is opened. */
function FilterList({
  value,
  onChange,
}: {
  value: string[]
  onChange: (next: string[]) => void
}) {
  // Only the Meta destinations connected to the Conversions API; Google Ads is
  // chosen with the platform filter.
  const options = useDestinationOptions({
    platform: "meta",
    connectedOnly: true,
  })
  const chosen = new Set(value)
  const isFull = value.length >= MAX_OVERVIEW_DESTINATIONS

  return (
    <DestinationSearchList
      isDisabled={(key) => isFull && !chosen.has(key)}
      isSelected={(key) => chosen.has(key)}
      onPick={({ key }) =>
        onChange(
          chosen.has(key)
            ? value.filter((chosenKey) => chosenKey !== key)
            : [...value, key],
        )
      }
      options={options}
    />
  )
}

/** Searchable multi-select of destinations by key; the choice narrows every Overview and Events figure. The chosen ones are chips above the list, named even when they are not on the loaded page. */
export function OverviewDestinationFilter({
  value,
  onChange,
}: {
  value: string[]
  onChange: (next: string[]) => void
}) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const picks = useSelectedDestinationPicks(open ? value : [])
  const isFull = value.length >= MAX_OVERVIEW_DESTINATIONS

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-expanded={open}
            className="max-w-64 justify-between"
            size="sm"
            variant={value.length > 0 ? "secondary" : "outline"}
          >
            <span className="truncate">
              {value.length === 0
                ? t("conversions.autoSend.allDestinations")
                : t("conversions.overview.filters.destinationCount", {
                    count: value.length,
                  })}
            </span>
            <ChevronsUpDownIcon
              aria-hidden="true"
              className="size-4 shrink-0 opacity-50"
            />
          </Button>
        }
      />
      <PopoverContent align="start" className="flex w-80 flex-col gap-2 p-0">
        <div className="px-3 pt-3">
          <DestinationChips
            items={picks}
            onRemove={(removed) =>
              onChange(value.filter((key) => key !== removed))
            }
          />
        </div>
        <FilterList onChange={onChange} value={value} />
        <div className="flex items-center justify-between gap-2 px-3 pb-3">
          {isFull ? (
            <span className="text-muted-foreground text-xs">
              {t("conversions.overview.filters.destinationLimit", {
                count: MAX_OVERVIEW_DESTINATIONS,
              })}
            </span>
          ) : (
            <span />
          )}
          <Button
            disabled={value.length === 0}
            onClick={() => onChange([])}
            size="sm"
            variant="ghost"
          >
            {t("conversions.destinations.clearFilters")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
