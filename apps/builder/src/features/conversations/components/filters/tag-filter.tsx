"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import {
  RadioGroup,
  RadioGroupItem,
} from "@chatbotx.io/ui/components/ui/radio-group"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { solidTagBadgeStyle } from "@chatbotx.io/utils/color"
import { useInfiniteQuery } from "@tanstack/react-query"
import { SearchIcon, TagsIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { type KeyboardEvent, useId, useState } from "react"
import { useWorkspaceId } from "@/hooks/routing"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"
import {
  countTagConditions,
  tagSectionCounts,
} from "../../lib/conversation-filter-url"
import {
  setTagMatch,
  setUntagged,
  type TagFilterSide,
  toggleTag,
} from "../../lib/filter-by-changes"
import { MAX_FILTER_VALUES } from "../../schema/query"
import {
  LimitHint,
  ListSkeleton,
  OptionRow,
  type PanelProps,
} from "./filter-rows"
import { tabAfterKey } from "./tablist-navigation"
import { ToolbarButton } from "./toolbar-button"

const TAG_SEARCH_DEBOUNCE_MS = 300

type SectionId = "tagsInclude" | "tagsExclude" | "tagMatch"

const SECTIONS: readonly SectionId[] = [
  "tagsInclude",
  "tagsExclude",
  "tagMatch",
]

const SECTION_LABEL_KEY = {
  tagsInclude: "inboxFilters.filterBy.tagsInclude",
  tagsExclude: "inboxFilters.filterBy.tagsExclude",
  tagMatch: "inboxFilters.filterBy.tagMatch",
} as const satisfies Record<SectionId, string>

/** The workspace's tags, searched on the server and paged, as ticks on one side. */
function TagsPanel({
  filters,
  onChange,
  side,
}: PanelProps & { side: TagFilterSide }) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const [search, setSearch] = useState("")
  const name = useDebouncedValue(search.trim(), TAG_SEARCH_DEBOUNCE_MS)
  const selected = side === "include" ? filters.tagIds : filters.excludeTagIds

  const tags = useInfiniteQuery(
    orpc.tagsAPI.privateListWorkspaceTagOptionsAPI.infiniteOptions({
      getNextPageParam: (page, pages) =>
        pages.length < page.pageCount ? pages.length + 1 : undefined,
      initialPageParam: 1,
      input: (page: number) => ({
        name: name || undefined,
        page,
        workspaceId,
      }),
    }),
  )
  const rows = tags.data?.pages.flatMap((page) => page.data) ?? []
  const isAtLimit = (selected?.length ?? 0) >= MAX_FILTER_VALUES

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <SearchIcon
          aria-hidden
          className="absolute start-2.5 top-2.5 size-4 text-muted-foreground"
        />
        <Input
          aria-label={t("inboxFilters.filterBy.searchTags")}
          className="ps-8"
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t("inboxFilters.filterBy.searchTags")}
          value={search}
        />
      </div>
      {side === "include" && (
        <OptionRow
          checked={filters.untagged === true}
          onCheckedChange={() =>
            onChange(setUntagged(filters, filters.untagged !== true))
          }
        >
          {t("inboxFilters.filterBy.untagged")}
        </OptionRow>
      )}
      {tags.isError && (
        <div className="flex flex-col items-start gap-2" role="alert">
          <p className="text-destructive text-sm">
            {t("inboxFilters.filterBy.loadError")}
          </p>
          <Button
            onClick={() => tags.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("actions.retry")}
          </Button>
        </div>
      )}
      {tags.isPending && <ListSkeleton />}
      {tags.isSuccess && rows.length === 0 && (
        <p className="px-2 py-4 text-center text-muted-foreground text-sm">
          {t("actions.noRecordFound")}
        </p>
      )}
      {rows.map((tag) => (
        <OptionRow
          checked={selected?.includes(tag.id) ?? false}
          disabled={isAtLimit && !selected?.includes(tag.id)}
          key={tag.id}
          onCheckedChange={() => onChange(toggleTag(filters, side, tag.id))}
        >
          <Badge
            className="min-w-0 max-w-full shrink truncate"
            style={solidTagBadgeStyle(tag.color)}
            variant="outline"
          >
            <span className="truncate">{tag.name}</span>
          </Badge>
        </OptionRow>
      ))}
      {isAtLimit && <LimitHint />}
      {tags.hasNextPage && (
        <Button
          disabled={tags.isFetchingNextPage}
          onClick={() => tags.fetchNextPage()}
          type="button"
          variant="outline"
        >
          {t("actions.loadMore")}
        </Button>
      )}
    </div>
  )
}

/** "All of the tags" or "any of them"; only meaningful next to included tags. */
function TagMatchPanel({ filters, onChange }: PanelProps) {
  const t = useTranslations()
  const hasIncludedTags = (filters.tagIds?.length ?? 0) > 0
  return (
    <div className="flex flex-col gap-2">
      <RadioGroup
        className="gap-1"
        disabled={!hasIncludedTags}
        onValueChange={(value) =>
          onChange(setTagMatch(filters, value === "any" ? "any" : "all"))
        }
        value={filters.tagMatch ?? "all"}
      >
        {(
          [
            ["all", "inboxFilters.filterBy.matchAll"],
            ["any", "inboxFilters.filterBy.matchAny"],
          ] as const
        ).map(([value, labelKey]) => (
          // biome-ignore lint/a11y/noLabelWithoutControl: the radio component renders the control
          <label
            className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 text-sm hover:bg-accent has-data-disabled:cursor-not-allowed"
            key={value}
          >
            <RadioGroupItem value={value} />
            {t(labelKey)}
          </label>
        ))}
      </RadioGroup>
      {!hasIncludedTags && (
        <p className="px-2 text-muted-foreground text-xs">
          {t("inboxFilters.filterBy.matchNeedsTags")}
        </p>
      )}
    </div>
  )
}

/**
 * The Tags icon of the toolbar and its popover: Has tags (with "No tags"),
 * Excludes tags and the tag condition (all / any). The number on the icon
 * counts included tags, excluded tags and "No tags"; the condition adds
 * nothing. Every edit goes through `filter-by-changes`, so a combination the
 * list rejects cannot be built.
 */
export function TagFilter({ filters, onChange }: PanelProps) {
  const t = useTranslations()
  const navId = useId()
  const [isOpen, setIsOpen] = useState(false)
  const [section, setSection] = useState<SectionId>("tagsInclude")
  const count = countTagConditions(filters)
  const counts = tagSectionCounts(filters)
  const sectionBadge: Record<SectionId, number> = {
    tagsInclude: counts.include,
    tagsExclude: counts.exclude,
    tagMatch: 0,
  }
  const name = t("inboxFilters.rail.tags")
  const label = count > 0 ? t("inboxFilters.rail.tagsActive", { count }) : name

  // Arrow keys move between sections (a vertical tablist): focus follows selection.
  const handleNavKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = tabAfterKey(event.key, SECTIONS, section, "vertical")
    if (next === undefined) {
      return
    }
    event.preventDefault()
    setSection(next)
    document.getElementById(`${navId}-${next}`)?.focus()
  }

  return (
    <Popover onOpenChange={setIsOpen} open={isOpen}>
      <Tooltip disabled={isOpen}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <ToolbarButton
                  aria-label={label}
                  aria-pressed={count > 0}
                  className="relative"
                  isActive={count > 0}
                />
              }
            />
          }
        >
          <TagsIcon aria-hidden className="size-4" />
          {count > 0 && (
            <Badge
              aria-hidden
              // Offset into the row's own padding (2 px sideways, 4 px above), so the icon stays readable at 24 and 32 px and the scroller does not clip it.
              className="absolute -end-0.5 -top-1 h-3.5 min-w-3.5 justify-center rounded-full px-0.5 text-[9px]"
            >
              {count}
            </Badge>
          )}
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <PopoverContent
        align="end"
        aria-label={name}
        className="w-[min(calc(100vw-1.5rem),34rem)] overflow-hidden p-0"
        side="bottom"
        sideOffset={6}
        style={{ maxHeight: "calc(var(--available-height) - 0.5rem)" }}
      >
        {/* Fixed height (capped by the room under the icon) so searching or switching tabs never resizes the popup; the tag list scrolls inside. */}
        <div className="flex h-[min(28rem,calc(var(--available-height)-0.5rem))]">
          <div
            aria-label={name}
            aria-orientation="vertical"
            className="flex w-32 shrink-0 flex-col gap-0.5 border-e p-2 sm:w-44"
            onKeyDown={handleNavKeyDown}
            role="tablist"
          >
            {SECTIONS.map((id) => (
              <button
                aria-controls={`${navId}-panel`}
                aria-selected={section === id}
                className={cn(
                  "flex min-h-9 items-center justify-between gap-2 rounded-md px-2.5 text-start text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                  section === id && "bg-accent font-medium",
                )}
                id={`${navId}-${id}`}
                key={id}
                onClick={() => setSection(id)}
                role="tab"
                tabIndex={section === id ? 0 : -1}
                type="button"
              >
                <span className="truncate">{t(SECTION_LABEL_KEY[id])}</span>
                {sectionBadge[id] > 0 && (
                  <Badge variant="secondary">{sectionBadge[id]}</Badge>
                )}
              </button>
            ))}
          </div>
          <div
            aria-labelledby={`${navId}-${section}`}
            className="min-w-0 flex-1 overflow-y-auto p-3"
            id={`${navId}-panel`}
            role="tabpanel"
          >
            {section === "tagsInclude" && (
              <TagsPanel filters={filters} onChange={onChange} side="include" />
            )}
            {section === "tagsExclude" && (
              <TagsPanel filters={filters} onChange={onChange} side="exclude" />
            )}
            {section === "tagMatch" && (
              <TagMatchPanel filters={filters} onChange={onChange} />
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
