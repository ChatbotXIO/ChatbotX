import { Button } from "@chatbotx.io/ui/components/ui/button"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { PanelLeftCloseIcon } from "lucide-react"
import type { ReactNode } from "react"

/** The collapsible section menu beside a page: title, collapse button and list. */
export function SectionPanel({
  title,
  collapseLabel,
  onCollapse,
  navLabel,
  className,
  collapseIconClassName,
  children,
}: {
  title: string
  collapseLabel: string
  onCollapse: () => void
  navLabel?: string
  className?: string
  collapseIconClassName?: string
  children: ReactNode
}) {
  return (
    <aside
      className={cn(
        "flex w-[220px] shrink-0 flex-col border-e bg-sidebar",
        className,
      )}
    >
      <div className="flex h-14 items-center justify-between ps-4 pe-2">
        <h2 className="font-bold text-lg">{title}</h2>
        <Button
          aria-label={collapseLabel}
          onClick={onCollapse}
          size="icon"
          variant="ghost"
        >
          <PanelLeftCloseIcon
            aria-hidden="true"
            className={collapseIconClassName}
          />
        </Button>
      </div>
      <nav aria-label={navLabel} className="flex flex-col gap-0.5 px-2 py-1">
        {children}
      </nav>
    </aside>
  )
}

/** One row of a section menu; the caller adds its height. */
export function sectionPanelItemClassName(isActive: boolean): string {
  return cn(
    "flex items-center gap-2.5 rounded-md px-3 text-sm transition-colors",
    isActive
      ? "bg-primary/10 font-medium text-foreground"
      : "text-muted-foreground hover:bg-accent hover:text-foreground",
  )
}
