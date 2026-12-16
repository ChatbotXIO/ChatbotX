"use client"

import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useFormatter, useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { SEGMENT_SELECTED } from "../lib/segment-styles"

export type CountedOption<Value extends string> = {
  /** `undefined` shows no count (not counted, or still loading). */
  count: number | undefined
  /** More exist than `count` says: shown as "n+". */
  hasMore?: boolean
  /** Decorative mark before the label. */
  icon?: ReactNode
  label: string
  value: Value
}

/** A segmented single choice whose segments may carry a post count. */
export const CountedToggleGroup = <Value extends string>({
  className,
  disabled,
  label,
  onChange,
  options,
  value,
}: {
  className?: string
  disabled?: boolean
  label: string
  onChange: (value: Value) => void
  options: readonly CountedOption<Value>[]
  value: Value
}) => {
  const t = useTranslations()
  const formatter = useFormatter()
  return (
    <ToggleGroup
      aria-label={label}
      className={cn("w-auto flex-wrap", className)}
      disabled={disabled}
      onValueChange={(values) => {
        const next = options.find((option) => option.value === values[0])
        if (next && next.value !== value) {
          onChange(next.value)
        }
      }}
      value={[value]}
      variant="outline"
    >
      {options.map((option) => (
        <ToggleGroupItem
          aria-label={
            option.count === undefined
              ? option.label
              : t("posts.calendar.list.filterCount", {
                  count: option.count,
                  label: option.label,
                })
          }
          className={cn(
            "w-auto flex-none gap-1.5 whitespace-nowrap px-3",
            SEGMENT_SELECTED,
          )}
          key={option.value}
          value={option.value}
        >
          {option.icon}
          {/* One text line: the smaller count stands on the label's baseline. */}
          <span className="inline-flex items-baseline gap-1.5">
            {option.label}
            {option.count === undefined ? null : (
              <span className="text-muted-foreground text-xs tabular-nums">
                {formatter.number(option.count)}
                {option.hasMore ? "+" : null}
              </span>
            )}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
