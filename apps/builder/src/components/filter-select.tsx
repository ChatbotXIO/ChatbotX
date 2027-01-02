"use client"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"

/** One choice out of a few as a labelled dropdown. */
export function FilterSelect<Value extends string>({
  label,
  options,
  value,
  onChange,
  className = "min-w-36",
  size = "sm",
  disabled,
  placeholder,
}: {
  label: string
  options: readonly { value: Value; label: string; disabled?: boolean }[]
  value: Value
  onChange: (value: Value) => void
  /** Classes of the trigger. */
  className?: string
  size?: "sm" | "default"
  disabled?: boolean
  /** Shown when `value` is none of the options. */
  placeholder?: string
}) {
  return (
    <Select
      disabled={disabled}
      items={[...options]}
      onValueChange={(next) => {
        const chosen = options.find((option) => option.value === next)
        if (chosen) {
          onChange(chosen.value)
        }
      }}
      value={value}
    >
      <SelectTrigger aria-label={label} className={className} size={size}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem
            disabled={option.disabled}
            key={option.value}
            value={option.value}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
