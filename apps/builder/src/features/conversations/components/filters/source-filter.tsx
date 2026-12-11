"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { LayersIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type KeyboardEvent, useId, useState } from "react"
import type { InboxUrlFilters } from "../../lib/conversation-filter-url"
import {
  appliedValueCount,
  applyDirectDrafts,
  applyPostsDraft,
  canApplyDirectDrafts,
  draftOf,
  hasSourceFilter,
  initialTab,
  isShowingKind,
  isTabDirty,
  SOURCE_TABS,
  type SourceDraft,
  type SourceTab,
} from "../../lib/source-filters"
import { SourceAdsPanel } from "./source-ads-panel"
import { SourcePostsPanel } from "./source-posts-panel"
import { SourceWebsitePanel } from "./source-website-panel"
import { tabAfterKey } from "./tablist-navigation"
import { ToolbarButton } from "./toolbar-button"

const TAB_LABEL_KEY = {
  posts: "inboxFilters.source.title",
  ads: "inboxFilters.source.ads.title",
  website: "inboxFilters.source.website.title",
} as const satisfies Record<SourceTab, string>

type SourceFilterProps = {
  filters: InboxUrlFilters
  onChange: (next: InboxUrlFilters) => void
}

/**
 * The Source item of the toolbar: a popover with three tabs, Posts (the
 * comments of posts, or the chats of customers who got a private reply from
 * them), Ads and Website. One draft holds every tab's choices. The "Filter"
 * of Ads and Website applies both (they never conflict, so an edit on the
 * other tab is not lost); Posts applies itself, because it can switch between
 * comments and chats. The list reloads once per apply. Applying a filter of
 * one kind (comment threads or chats) turns off what only exists for the
 * other, so no state can build a request the list refuses; the tab says so
 * before it is applied. A tab shows the number of values it carries and a dot
 * while its draft is not applied.
 */
export function SourceFilter({ filters, onChange }: SourceFilterProps) {
  const t = useTranslations()
  const navId = useId()
  const [isOpen, setIsOpen] = useState(false)
  const [tab, setTab] = useState<SourceTab>("posts")
  const [draft, setDraft] = useState<SourceDraft>(() => draftOf(filters))
  const isActive = hasSourceFilter(filters)
  const label = t("inboxFilters.rail.source")

  const handleOpenChange = (open: boolean) => {
    // The draft restarts from what is applied each time the popover opens.
    if (open) {
      setDraft(draftOf(filters))
      setTab(initialTab(filters))
    }
    setIsOpen(open)
  }
  const patchDraft = (patch: Partial<SourceDraft>) =>
    setDraft((current) => ({ ...current, ...patch }))
  const apply = (next: InboxUrlFilters) => {
    onChange(next)
    setIsOpen(false)
  }

  // Arrow keys move between the tabs: focus follows selection.
  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = tabAfterKey(event.key, SOURCE_TABS, tab, "horizontal")
    if (next === undefined) {
      return
    }
    event.preventDefault()
    setTab(next)
    document.getElementById(`${navId}-${next}`)?.focus()
  }

  const replacesComments = isShowingKind(filters, "comment")
  const replacesReviews = isShowingKind(filters, "review")
  const canApplyDirect = canApplyDirectDrafts(filters, draft)
  return (
    <Popover onOpenChange={handleOpenChange} open={isOpen}>
      <Tooltip disabled={isOpen}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ToolbarButton
                  aria-label={label}
                  aria-pressed={isActive}
                  isActive={isActive}
                />
              }
            />
          }
        >
          <LayersIcon aria-hidden className="size-4" />
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        className="w-[min(calc(100vw-1.5rem),42rem)] overflow-hidden"
        side="bottom"
        sideOffset={6}
        // The popup never outgrows the room under the icon: the tab's body
        // scrolls, the tabs and the apply buttons stay in view.
        style={{ maxHeight: "calc(var(--available-height) - 0.5rem)" }}
      >
        <div
          aria-label={label}
          aria-orientation="horizontal"
          className="flex shrink-0 gap-1 border-b pb-2"
          onKeyDown={handleTabKeyDown}
          role="tablist"
        >
          {SOURCE_TABS.map((id) => {
            const count = appliedValueCount(filters, id)
            const isDirty = isTabDirty(id, draft, filters)
            return (
              <button
                aria-controls={`${navId}-panel`}
                aria-selected={tab === id}
                className={cn(
                  "flex min-h-9 min-w-0 items-center gap-2 rounded-md px-3 text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                  tab === id && "bg-accent font-medium",
                )}
                id={`${navId}-${id}`}
                key={id}
                onClick={() => setTab(id)}
                role="tab"
                tabIndex={tab === id ? 0 : -1}
                type="button"
              >
                <span className="truncate">{t(TAB_LABEL_KEY[id])}</span>
                {count > 0 && <Badge variant="secondary">{count}</Badge>}
                {isDirty && (
                  <>
                    <span
                      aria-hidden
                      className="size-1.5 shrink-0 rounded-full bg-primary"
                    />
                    <span className="sr-only">
                      {t("inboxFilters.source.notApplied")}
                    </span>
                  </>
                )}
              </button>
            )
          })}
        </div>
        <div
          aria-labelledby={`${navId}-${tab}`}
          className="flex min-h-0 flex-1 flex-col gap-2.5"
          id={`${navId}-panel`}
          role="tabpanel"
        >
          {tab === "posts" && (
            <SourcePostsPanel
              draft={draft}
              hasApplied={appliedValueCount(filters, "posts") > 0}
              onApply={(side) => apply(applyPostsDraft(filters, draft, side))}
              onDraft={patchDraft}
              replacesComments={replacesComments}
              replacesMessageFilters={isShowingKind(filters, "direct")}
              replacesReviews={replacesReviews}
            />
          )}
          {tab === "ads" && (
            <SourceAdsPanel
              canApply={canApplyDirect}
              draft={draft}
              onApply={() => apply(applyDirectDrafts(filters, draft))}
              onDraft={patchDraft}
              replacesComments={replacesComments}
              replacesReviews={replacesReviews}
            />
          )}
          {tab === "website" && (
            <SourceWebsitePanel
              canApply={canApplyDirect}
              draft={draft}
              onApply={() => apply(applyDirectDrafts(filters, draft))}
              onDraft={patchDraft}
              replacesComments={replacesComments}
              replacesReviews={replacesReviews}
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
