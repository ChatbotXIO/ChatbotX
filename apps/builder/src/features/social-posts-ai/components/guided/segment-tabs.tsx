"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import { type KeyboardEvent, useRef } from "react"

export const segmentTabId = (scope: string, value: string) =>
  `${scope}-tab-${value}`
export const segmentPanelId = (scope: string) => `${scope}-panel`

/**
 * The flow's tabs: a row of choices that follow the tab pattern. One stop in
 * the tab order, arrow keys move between them, and each controls the panel
 * `segmentPanelId(scope)`, which its parent labels with the active tab.
 * `fill` makes them share the row's width.
 */
export const SegmentTabs = <Value extends string>({
  active,
  fill = false,
  items,
  onChange,
  scope,
}: {
  active: Value | undefined
  fill?: boolean
  items: readonly { label: string; value: Value }[]
  onChange: (value: Value) => void
  scope: string
}) => {
  const buttons = useRef(new Map<Value, HTMLButtonElement>())
  const move = (event: KeyboardEvent, index: number) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    if (step === undefined) {
      return
    }
    event.preventDefault()
    const next = items[(index + step + items.length) % items.length]
    if (next) {
      onChange(next.value)
      buttons.current.get(next.value)?.focus()
    }
  }
  return (
    <div className="flex gap-1.5 overflow-x-auto" role="tablist">
      {items.map((item, index) => {
        const isActive = item.value === active
        return (
          <button
            aria-controls={segmentPanelId(scope)}
            aria-selected={isActive}
            className={cn(
              "min-h-8 pointer-coarse:min-h-11 shrink-0 cursor-pointer rounded-lg px-3 font-semibold text-[13px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              fill && "flex-1",
              isActive
                ? "bg-primary/10 text-primary"
                : "bg-card text-foreground",
            )}
            id={segmentTabId(scope, item.value)}
            key={item.value}
            onClick={() => onChange(item.value)}
            onKeyDown={(event) => move(event, index)}
            ref={(element) => {
              if (element) {
                buttons.current.set(item.value, element)
              }
            }}
            role="tab"
            tabIndex={isActive ? 0 : -1}
            type="button"
          >
            {item.label}
          </button>
        )
      })}
    </div>
  )
}
