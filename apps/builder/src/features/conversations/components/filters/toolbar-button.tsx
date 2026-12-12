"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { CircleIcon } from "lucide-react"
import type { ComponentProps } from "react"

type ToolbarButtonProps = Omit<
  ComponentProps<typeof Button>,
  "variant" | "size"
> & {
  /** The filter this item stands for is on. */
  isActive: boolean
  /** On, but not a filter: the "All" item, which is lit while no filter is set. */
  isNeutral?: boolean
}

/**
 * The card of a toolbar submenu: wider than the 32px icon it hangs from (the
 * menu primitive would otherwise size it to the trigger), with a firmer edge
 * so it reads against the page in dark mode.
 */
export const TOOLBAR_MENU_CLASS =
  "min-w-56 p-2 shadow-lg ring-foreground/15 dark:ring-foreground/25"

/**
 * One icon of the filter toolbar. An active item is an accent icon on a light
 * tint of the same colour, never a solid fill, so the row stays quiet; "All"
 * uses a neutral surface. The focus ring and the hover surface come from the
 * theme tokens, so both themes follow the app.
 */
export function ToolbarButton({
  className,
  isActive,
  isNeutral = false,
  ...props
}: ToolbarButtonProps) {
  let tone = "text-muted-foreground hover:text-foreground"
  if (isActive) {
    tone = isNeutral
      ? "bg-accent text-accent-foreground"
      : "bg-primary/12 text-primary hover:bg-primary/20 hover:text-primary dark:hover:bg-primary/20"
  }
  return (
    <Button
      className={cn(
        // 32 px while the row has room, down to 24 px (WCAG 2.5.8) when it does not; the row scrolls only below that.
        // A transparent 1 px border with the background clipped to the padding box: a tint or a hover stops 1 px inside each edge, so lit neighbours that touch (the row has no gap) still show a seam, at no cost in width. The focus ring is inset so the scroller's padding edge never clips it on the first and last icon.
        "h-7 w-8 min-w-6 shrink rounded-md border border-transparent bg-clip-padding px-0 transition-colors focus-visible:ring-inset has-[>svg]:px-0",
        tone,
        className,
      )}
      data-active={isActive ? "" : undefined}
      type="button"
      variant="ghost"
      {...props}
    />
  )
}

/** The design system's radio look (see `RadioGroupItem`), decorative: the option's `aria-checked` carries the state. */
export function ToolbarRadioMark({ isSelected }: { isSelected: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex aspect-square size-4 shrink-0 items-center justify-center rounded-full border border-input shadow-xs dark:bg-input/30",
        isSelected && "border-primary",
      )}
    >
      {isSelected && (
        <CircleIcon className="size-2 fill-primary text-primary" />
      )}
    </span>
  )
}
