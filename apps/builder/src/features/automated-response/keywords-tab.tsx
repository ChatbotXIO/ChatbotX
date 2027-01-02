"use client"

import type { AutomatedResponseType } from "@chatbotx.io/database/partials"
import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { FLAT_TAB_CLASS } from "@/components/app-tab"
import { LinkPendingSpinner } from "@/components/navigation-pending"
import { useWorkspaceId } from "@/hooks/routing"

/** The list page of each keyword type, in the order the switch shows them. */
const KEYWORD_LIST_OF_TYPE = {
  inbound: {
    segment: "automated-responses",
    labelKey: "keywords.tabs.contact",
  },
  outbound: {
    segment: "page-automated-responses",
    labelKey: "keywords.tabs.page",
  },
} as const satisfies Record<
  AutomatedResponseType,
  { segment: string; labelKey: string }
>

interface KeywordsTabProps {
  /** The type being listed, created or edited. */
  activeType: AutomatedResponseType
}

/** On a create or edit page the active link leads back to its list, not to the page itself. */
function currentMarker(isActive: boolean, isOnList: boolean) {
  if (!isActive) {
    return
  }
  return isOnList ? "page" : "true"
}

/** The Contact / Page switch above a keyword list or form. */
export function KeywordsTab({ activeType }: KeywordsTabProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const pathname = usePathname()

  return (
    // `data-local-navigation-pending`: the clicked link shows its own spinner,
    // so the workspace-wide skeleton leaves the page on screen.
    // The line is outside the scroller, so the active underline can sit on it.
    <div className="in-data-[card-surface=flat]:mb-4 mb-7 border-b">
      <nav
        aria-label={t("keywords.title")}
        className="scrollbar-hide -mb-px flex gap-7 overflow-x-auto"
        data-local-navigation-pending=""
      >
        {Object.values(KEYWORD_LIST_OF_TYPE).map(({ segment, labelKey }) => {
          const isActive = segment === KEYWORD_LIST_OF_TYPE[activeType].segment
          const href = `/space/${workspaceId}/${segment}`
          return (
            <Link
              aria-current={currentMarker(isActive, href === pathname)}
              className={cn(
                "flex shrink-0 items-center gap-2 whitespace-nowrap rounded-t-sm border-b-2 py-3.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isActive
                  ? "border-foreground font-semibold text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
                FLAT_TAB_CLASS,
              )}
              href={href}
              key={segment}
            >
              {t(labelKey)}
              <LinkPendingSpinner />
            </Link>
          )
        })}
      </nav>
    </div>
  )
}
