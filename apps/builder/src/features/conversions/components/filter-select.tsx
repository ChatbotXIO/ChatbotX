"use client"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"

/** One choice out of a few as a labelled dropdown: the filter control of Overview and Events. */
export function FilterSelect<Value extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: readonly { value: Value; label: string }[]
  value: Value
  onChange: (value: Value) => void
}) {
  return (
    <Select
      items={[...options]}
      onValueChange={(next) => {
        const chosen = options.find((option) => option.value === next)
        if (chosen) {
          onChange(chosen.value)
        }
      }}
      value={value}
    >
      <SelectTrigger aria-label={label} className="min-w-36" size="sm">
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
