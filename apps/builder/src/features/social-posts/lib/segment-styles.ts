import { cn } from "@chatbotx.io/ui/lib/utils"

/**
 * The selected item of a segmented toggle in the Posts area: a primary tint
 * instead of the library's grey `accent`. `data-pressed` is the attribute
 * base-ui's Toggle sets on a pressed item.
 */
export const SEGMENT_SELECTED =
  "data-pressed:bg-primary/10 data-pressed:text-primary data-pressed:hover:bg-primary/15 data-pressed:hover:text-primary"

/**
 * The 32 px controls of the Posts area keep their height with a mouse; a
 * touch screen gets the 44 px target.
 */
export const TOUCH_HEIGHT = "pointer-coarse:min-h-11"

/**
 * One choice of a row of chips in the Posts area (a page to post on, the
 * post's language): a compact bordered button, primary-tinted when chosen.
 */
export const optionChipClass = (isActive: boolean): string =>
  cn(
    TOUCH_HEIGHT,
    "flex h-8 items-center gap-1.5 rounded-md border bg-card px-2.5 text-sm shadow-xs outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
    isActive && "border-primary bg-primary/10 text-primary hover:bg-primary/15",
  )
