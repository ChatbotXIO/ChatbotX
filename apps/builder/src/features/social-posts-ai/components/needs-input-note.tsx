import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import type { ReactNode } from "react"

type NeedsInputNoteProps = {
  children: ReactNode
  action?: { label: string; onClick: () => void }
  /** `amber` asks the seller for something; `muted` only informs. */
  tone?: "amber" | "muted"
  /** Anything else on the right (a link, a button of its own), instead of `action`. */
  trailing?: ReactNode
}

export const NeedsInputNote = ({
  children,
  action,
  tone = "amber",
  trailing,
}: NeedsInputNoteProps) => (
  <div
    className={cn(
      "flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-[13px] leading-snug",
      tone === "amber"
        ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
        : "bg-muted",
    )}
  >
    <span>{children}</span>
    {trailing}
    {action ? (
      <Button
        className="h-auto min-h-8 pointer-coarse:min-h-11 shrink-0 p-0 font-semibold text-inherit"
        onClick={action.onClick}
        type="button"
        variant="link"
      >
        {action.label}
      </Button>
    ) : null}
  </div>
)
