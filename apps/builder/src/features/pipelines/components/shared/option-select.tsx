"use client"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import type { ReactNode } from "react"

export type SelectOption = { value: string; label: string }

type OptionSelectProps = {
  id?: string
  value: string
  onValueChange: (value: string) => void
  /** Fires as the list opens or closes, e.g. to load the options lazily. */
  onOpenChange?: (open: boolean) => void
  options: SelectOption[]
  /** Label of the empty (`""`) choice; omit when a value is always required. */
  emptyLabel?: string
  /** Shown while no option is chosen and there is no empty choice. */
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
  className?: string
  /** Text the closed trigger shows for the selected value; the list keeps the full labels. */
  renderValue?: (value: string) => ReactNode
}

/** The base-ui select reserves null for "nothing", so `""` travels as this sentinel. */
const EMPTY_VALUE = "__empty__"

/** `""` is the empty choice when there is one, and "nothing chosen" (the placeholder) when there is not. */
const selectedValue = (value: string, emptyLabel: string | undefined) => {
  if (value !== "") {
    return value
  }
  return emptyLabel ? EMPTY_VALUE : null
}

/** A single-choice select over plain `{ value, label }` options; `""` is the empty choice. */
export function OptionSelect({
  id,
  value,
  onValueChange,
  onOpenChange,
  options,
  emptyLabel,
  placeholder,
  ariaLabel,
  disabled,
  className,
  renderValue,
}: OptionSelectProps) {
  const items = emptyLabel
    ? [{ value: EMPTY_VALUE, label: emptyLabel }, ...options]
    : options
  return (
    <Select
      disabled={disabled}
      items={items}
      onOpenChange={onOpenChange}
      onValueChange={(next) =>
        onValueChange(
          typeof next !== "string" || next === EMPTY_VALUE ? "" : next,
        )
      }
      value={selectedValue(value, emptyLabel)}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        className={className ?? "w-full"}
        id={id}
      >
        <SelectValue placeholder={placeholder}>
          {renderValue
            ? (selected: unknown) => {
                if (typeof selected !== "string") {
                  return null
                }
                // The empty choice is named by its label; the renderer only sees real values.
                return selected === EMPTY_VALUE
                  ? emptyLabel
                  : renderValue(selected)
              }
            : undefined}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
