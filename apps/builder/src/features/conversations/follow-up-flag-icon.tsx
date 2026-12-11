import { cn } from "@chatbotx.io/ui/lib/utils"
import { FlagIcon, type LucideProps } from "lucide-react"

/**
 * The follow-up flag, one look for the list row, the conversation menu and the
 * funnel's Status option and chips: an orange flag whose outline reaches 3:1
 * (WCAG 1.4.11) on white (orange-600, 3.56:1) and on the dark surface
 * (orange-400, 8.75:1 on near-black). The colour classes come AFTER the caller's
 * `className`, so a parent that forces `text-muted-foreground` on its icons (the
 * multi-select) never turns it grey: tailwind-merge keeps the last one.
 */
export function FollowUpFlagIcon({ className, ...props }: LucideProps) {
  return (
    <FlagIcon
      aria-hidden
      className={cn(
        className,
        "fill-orange-400 text-orange-600 dark:text-orange-400",
      )}
      {...props}
    />
  )
}
