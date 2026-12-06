"use client"

import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"

type ChoiceChip<Value extends string> = {
  value: Value
  label: string
  /** Shown after the label; `null` shows none. */
  count?: number | null
}

type ChoiceChipsProps<Value extends string> = {
  /** Names the group for assistive technology. */
  label: string
  options: readonly ChoiceChip<Value>[]
  value: Value
  onChange: (value: Value) => void
  /** Keep every chip on one line and scroll sideways when they do not fit, instead of wrapping to a second line. */
  noWrap?: boolean
}

/**
 * One choice out of a few, for filters. The selected chip is outlined and tinted
 * in the primary colour (the pattern of the Send event picker), which stays
 * obvious in the dark theme where a secondary fill is not.
 */
export function ChoiceChips<Value extends string>({
  label,
  options,
  value,
  onChange,
  noWrap = false,
}: ChoiceChipsProps<Value>) {
  const group = (
    <ToggleGroup
      aria-label={label}
      className={noWrap ? "w-max flex-nowrap" : "w-auto flex-wrap"}
      onValueChange={(values) => {
        const next = options.find((option) => option.value === values[0])
        // Clicking the selected chip would clear a single choice: keep it.
        if (next && next.value !== value) {
          onChange(next.value)
        }
      }}
      size="sm"
      value={[value]}
      variant="outline"
    >
      {options.map((option) => (
        <ToggleGroupItem
          className="w-auto flex-none gap-1.5 whitespace-nowrap px-3 data-pressed:border-primary data-pressed:bg-primary/10 data-pressed:font-semibold data-pressed:text-primary"
          key={option.value}
          value={option.value}
        >
          {option.label}
          {option.count == null ? null : (
            <span className="text-xs tabular-nums opacity-70">
              {option.count}
            </span>
          )}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
  return noWrap ? (
    <div className="max-w-full overflow-x-auto">{group}</div>
  ) : (
    group
  )
}
