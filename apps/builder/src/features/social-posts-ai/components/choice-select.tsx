"use client"

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"

/** One list of choices (models or voices) as a dropdown: long lists stay one line tall. */
export const ChoiceSelect = ({
  disabled = false,
  label,
  onPick,
  options,
  placeholder = label,
  value,
}: {
  disabled?: boolean
  label: string
  onPick: (value: string) => void
  options: readonly { label: string; value: string }[]
  /** What the closed list says while nothing is chosen (default: its name). */
  placeholder?: string
  value: string | null
}) => (
  <Select
    disabled={disabled}
    onValueChange={(next) => {
      // The shown choice may be only the default: picking it saves it.
      if (typeof next === "string") {
        onPick(next)
      }
    }}
    value={value}
  >
    <SelectTrigger aria-label={label} className="w-full sm:max-w-xs">
      <SelectValue placeholder={placeholder}>
        {options.find((option) => option.value === value)?.label}
      </SelectValue>
    </SelectTrigger>
    <SelectContent>
      {options.map((option) => (
        <SelectItem
          key={option.value}
          label={option.label}
          value={option.value}
        >
          {option.label}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
)
