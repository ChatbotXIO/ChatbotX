"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { CommandItem } from "@chatbotx.io/ui/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Check, ChevronsUpDown } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { useConversionDestination } from "../hooks/use-conversions"
import { useDestinationOptions } from "../hooks/use-destination-options"
import { describeDestination } from "../lib/destination-label"
import { DestinationSearchList } from "./destination-search-list"

type DestinationSelectProps = {
  /** The id of the visible label element, so the trigger announces "label, value". */
  labelId: string
  value: string | null
  onChange: (destinationKey: string) => void
  /** Only the destinations that can send now (the default: the set the send and rule routes accept). */
  connectedOnly?: boolean
  /** A first choice that clears the value ("All destinations"); `onClear` runs when it is picked. */
  clear?: { label: string; onClear: () => void }
  placeholder?: string
  disabled?: boolean
}

/**
 * One Meta destination, searchable by name on the server so a long list is never
 * cut at the first page: the destination an in-store sale or an import goes to,
 * the one a rule is created on, and the Auto send filter.
 */
export function DestinationSelect({
  labelId,
  value,
  onChange,
  connectedOnly = true,
  clear,
  placeholder,
  disabled,
}: DestinationSelectProps) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const options = useDestinationOptions({ platform: "meta", connectedOnly })
  const selected = useConversionDestination(value)
  const valueId = useId()
  if (options.list.isPending) {
    return <Skeleton className="h-9 w-full" />
  }
  const label =
    options.items.find((item) => item.destinationKey === value) ?? selected.data
  const text = label
    ? describeDestination(t, label)
    : (clear?.label ??
      placeholder ??
      t("conversions.send.customer.destinationPlaceholder"))

  return (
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
              {value === null && clear ? clear.label : text}
            </span>
            <ChevronsUpDown className="ms-2 size-4 shrink-0 opacity-50" />
          </Button>
        }
      />
      <PopoverContent align="start" className="w-(--anchor-width) p-0">
        <DestinationSearchList
          isSelected={(key) => key === value}
          leading={
            clear ? (
              <CommandItem
                onSelect={() => {
                  clear.onClear()
                  setOpen(false)
                }}
                value="clear"
              >
                <span className="flex-1 truncate">{clear.label}</span>
                <Check
                  className={
                    value === null
                      ? "ms-auto size-4 opacity-100"
                      : "ms-auto size-4 opacity-0"
                  }
                />
              </CommandItem>
            ) : null
          }
          onPick={({ key }) => {
            onChange(key)
            setOpen(false)
          }}
          options={options}
        />
      </PopoverContent>
    </Popover>
  )
}
