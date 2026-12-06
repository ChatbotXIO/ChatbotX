"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { ChevronsUpDown } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { useDestinationOptions } from "../hooks/use-destination-options"
import { DestinationChips } from "./destination-chips"
import {
  type DestinationPick,
  DestinationSearchList,
} from "./destination-search-list"

type DestinationMultiSelectProps = {
  labelId: string
  /** The chosen destinations with the names they were picked by (a name read in a search stays known after the search changes). */
  value: DestinationPick[]
  onChange: (value: DestinationPick[]) => void
  /** The most destinations that can be chosen. */
  max: number
  disabled?: boolean
}

/**
 * Several connected destinations, picked from a server-searched, paged list: the
 * "Apply to" of a rule. The chosen ones are shown as removable chips, so the
 * choice stays visible whatever the search says.
 */
export function DestinationMultiSelect({
  labelId,
  value,
  onChange,
  max,
  disabled,
}: DestinationMultiSelectProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const options = useDestinationOptions({
    platform: "meta",
    connectedOnly: true,
  })
  const valueId = useId()
  const chosen = new Set(value.map(({ key }) => key))
  const atLimit = value.length >= max

  return (
    <div className="flex flex-col gap-2">
      <Popover onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          render={
            <Button
              aria-labelledby={`${labelId} ${valueId}`}
              className="w-full justify-between font-normal"
              disabled={disabled}
              type="button"
              variant="outline"
            >
              <span className="truncate" id={valueId}>
                {t("conversions.rule.apply.chooseDestinations")}
              </span>
              <ChevronsUpDown className="ms-2 size-4 shrink-0 opacity-50" />
            </Button>
          }
        />
        <PopoverContent align="start" className="w-(--anchor-width) p-0">
          <DestinationSearchList
            isDisabled={(key) => atLimit && !chosen.has(key)}
            isSelected={(key) => chosen.has(key)}
            onPick={(pick) =>
              onChange(
                chosen.has(pick.key)
                  ? value.filter(({ key }) => key !== pick.key)
                  : [...value, pick],
              )
            }
            options={options}
          />
        </PopoverContent>
      </Popover>
      <DestinationChips
        disabled={disabled}
        items={value}
        onRemove={(removed) =>
          onChange(value.filter(({ key }) => key !== removed))
        }
      />
      <p className="text-muted-foreground text-xs">
        {t("conversions.rule.apply.selected", { count: value.length, max })}
      </p>
    </div>
  )
}
