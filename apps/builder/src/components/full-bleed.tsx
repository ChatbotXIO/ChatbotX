import { cn } from "@chatbotx.io/ui/lib/utils"
import type { ReactNode } from "react"

/** The padding and rhythm of the workspace shell's content column. */
export const SHELL_CONTENT_CLASS = "gap-4 p-4 md:p-6"

/**
 * Cancels the padding of `SHELL_CONTENT_CLASS`; the two change together.
 *
 * Under a workspace banner (`data-workspace-banners` in the layout) the top
 * bleed is dropped, or it would cover the banner. The selector reads from
 * `<main>` because a bleeding page is not always the banners' direct sibling.
 */
export const SHELL_BLEED_CLASS =
  "-m-4 md:-m-6 [main:has(>[data-workspace-banners]>*)_&]:mt-0"

type FullBleedProps = {
  children: ReactNode
  className?: string
}

/**
 * Hands a page the whole shell viewport: no content padding, full height.
 *
 * The shell (`app/space/[workspaceId]/layout.tsx`) pads its `<main>` with
 * `SHELL_CONTENT_CLASS`. Surfaces that own the whole viewport — the inbox, primarily —
 * need that padding gone. Doing it inline with a bare negative margin couples
 * the page to a spacing value it cannot see: change the shell's padding and the
 * page silently gains or loses a gutter, with nothing to grep for.
 *
 * Keeping the mirror here makes the pair greppable and gives it one place to
 * change. **`SHELL_BLEED_CLASS` must stay the negation of the shell's padding.**
 *
 * The shell's `<main>` is a flex column stretched to at least the viewport, so
 * `flex-1` is what makes the height *derived* rather than a hand-copied `dvh`
 * value: a page nested here ends exactly where the shell ends, whatever else
 * (a trial banner, a deletion banner) shares the column. `min-h-0` keeps that
 * true in the other direction — the page's own content can never push the
 * column past the viewport — so a full-bleed page must scroll its overflow
 * inside its own panes.
 *
 * `flex-1` can only resolve to the viewport if some ancestor has a *definite*
 * height, and the shell's wrapper is `min-h-svh` — a floor, not a height — so
 * on its own it grows with content and the page runs off the bottom. That is
 * what `data-full-bleed` is for: the shell matches it with `:has()` and caps
 * itself at the viewport for exactly the pages that opt in, leaving every
 * ordinary (body-scrolling) page alone. **Both halves live in
 * `app/space/[workspaceId]/layout.tsx` — grep `data-full-bleed`.**
 */
export function FullBleed({ children, className }: FullBleedProps) {
  return (
    <div
      className={cn(
        SHELL_BLEED_CLASS,
        "flex min-h-0 flex-1 flex-col",
        className,
      )}
      data-full-bleed
    >
      {children}
    </div>
  )
}
