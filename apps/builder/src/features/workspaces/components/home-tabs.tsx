import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { type HomeTab, homeTabs } from "../schema/home-search-params"

const HOME_TAB_HREFS = {
  workspaces: "/",
  templates: "/?tab=templates",
  "ai-credit": "/?tab=ai-credit",
} as const satisfies Record<HomeTab, string>

/** The id of a tab's link, which the tab's content region points back to. */
export const homeTabLinkId = (tab: HomeTab): string => `home-tab-${tab}`

type HomeTabsProps = {
  activeTab: HomeTab
  /** The accessible name of the group of tabs. */
  navLabel: string
  labels: Record<HomeTab, string>
  /** The number shown next to each tab label. */
  counts: Partial<Record<HomeTab, number>>
  visibleTabs?: readonly HomeTab[]
}

/**
 * The sections of the home page as plain text links: the open one reads as the
 * heading, the others are muted. They are real links, so each section has its
 * own URL, survives a reload and works without client JavaScript.
 */
export function HomeTabs({
  activeTab,
  navLabel,
  labels,
  counts,
  visibleTabs = homeTabs,
}: HomeTabsProps) {
  return (
    <nav
      aria-label={navLabel}
      className="flex flex-wrap items-baseline gap-x-5 gap-y-3"
    >
      {visibleTabs.map((tab) => {
        const isActive = tab === activeTab
        return (
          <Link
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "rounded-sm font-semibold text-base outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              isActive
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            href={HOME_TAB_HREFS[tab]}
            id={homeTabLinkId(tab)}
            key={tab}
            scroll={false}
          >
            {labels[tab]}
            {counts[tab] !== undefined && (
              <span className="ms-2 font-medium text-muted-foreground text-sm tabular-nums">
                {counts[tab]}
              </span>
            )}
          </Link>
        )
      })}
    </nav>
  )
}
