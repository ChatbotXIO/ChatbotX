"use client"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"

export type SelectOption<TValue extends string> = {
  value: TValue
  label: string
}

type OptionSelectProps<TValue extends string> = {
  ariaLabel: string
  value: TValue
  options: readonly SelectOption<TValue>[]
  onChange: (value: TValue) => void
  disabled?: boolean
  className?: string
}

/** A select over a closed list of values: the change handler only ever sees a listed value. */
export function OptionSelect<TValue extends string>({
  ariaLabel,
  value,
  options,
  onChange,
  disabled = false,
  className,
}: OptionSelectProps<TValue>) {
  return (
    <Select
      disabled={disabled}
      items={options}
      onValueChange={(next) => {
        const match = options.find((option) => option.value === next)
        if (match) {
          onChange(match.value)
        }
      }}
      value={value}
    >
      <SelectTrigger aria-label={ariaLabel} className={className} size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
