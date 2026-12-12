"use client"

import type { ContactActivityMatch } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { XIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { valueLimit } from "../../lib/source-filters"
import { ListSkeleton } from "./filter-rows"

/** How long the search boxes of the tabs wait after the last key before asking the server. */
export const SOURCE_SEARCH_DEBOUNCE_MS = 400

type SourcePanelProps = {
  /** The apply row: it stays in view under the body. */
  footer: ReactNode
  children: ReactNode
}

/**
 * The shape every tab has: the body scrolls when the popover is short and the
 * footer, with the apply buttons, stays under it. The value lists inside the
 * body keep a floor of their own (`min-h-28 shrink-0`), so the body scrolls
 * instead of squeezing a list down to nothing.
 */
export function SourcePanel({ children, footer }: SourcePanelProps) {
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        {children}
      </div>
      {footer}
    </>
  )
}

type ChoiceGroupProps<T extends string> = {
  /** Names the group for assistive technology; the options carry the visible text. */
  label: string
  value: T
  options: readonly { value: T; label: string; disabled?: boolean }[]
  onChange: (value: T) => void
}

/** One choice out of a few, as pressed buttons (like the live filter of the Posts tab). */
export function ChoiceGroup<T extends string>({
  label,
  onChange,
  options,
  value,
}: ChoiceGroupProps<T>) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <Button
          aria-pressed={value === option.value}
          disabled={option.disabled}
          key={option.value}
          onClick={() => onChange(option.value)}
          size="sm"
          type="button"
          variant={value === option.value ? "default" : "outline"}
        >
          {option.label}
        </Button>
      ))}
    </fieldset>
  )
}

type MatchControlsProps = {
  match: ContactActivityMatch
  relation: "touch" | "origin"
  /** Values in the draft: "A and B" is refused above its limit. */
  valueCount: number
  onMatch: (match: ContactActivityMatch) => void
  onRelation: (relation: "touch" | "origin") => void
}

/**
 * "A or B" / "A and B" and "Contains" / "Originated from", the two switches the
 * Ads and Website tabs share. "A and B" cannot be picked while the draft holds
 * more values than it allows, and the line under the switch says so.
 */
export function MatchControls({
  match,
  onMatch,
  onRelation,
  relation,
  valueCount,
}: MatchControlsProps) {
  const t = useTranslations()
  const allLimit = valueLimit("all")
  const isAllBlocked = valueCount > allLimit
  return (
    <div className="flex flex-col gap-2">
      <ChoiceGroup
        label={t("inboxFilters.source.match.label")}
        onChange={onMatch}
        options={[
          { value: "any", label: t("inboxFilters.source.match.any") },
          {
            value: "all",
            label: t("inboxFilters.source.match.all"),
            disabled: isAllBlocked,
          },
        ]}
        value={match}
      />
      {isAllBlocked && (
        <p className="text-muted-foreground text-xs">
          {t("inboxFilters.source.match.allLimit", { max: allLimit })}
        </p>
      )}
      <ChoiceGroup
        label={t("inboxFilters.source.relation.label")}
        onChange={onRelation}
        options={[
          { value: "touch", label: t("inboxFilters.source.relation.touch") },
          { value: "origin", label: t("inboxFilters.source.relation.origin") },
        ]}
        value={relation}
      />
      <p className="text-muted-foreground text-xs">
        {t(
          relation === "touch"
            ? "inboxFilters.source.relation.touchHint"
            : "inboxFilters.source.relation.originHint",
        )}
      </p>
    </div>
  )
}

type SelectedValuesProps = {
  items: readonly { value: string; label: string; title?: string }[]
  onRemove: (value: string) => void
}

/** The values the draft holds as removable chips, whether or not their rows are loaded. */
export function SelectedValues({ items, onRemove }: SelectedValuesProps) {
  const t = useTranslations()
  if (items.length === 0) {
    return null
  }
  return (
    <ul
      aria-label={t("inboxFilters.source.selectedValues")}
      className="m-0 flex max-h-20 shrink-0 list-none flex-wrap gap-1.5 overflow-y-auto p-0"
    >
      {items.map((item) => (
        <li className="flex min-w-0 max-w-full" key={item.value}>
          <Badge
            className="min-w-0 max-w-full gap-1 pe-0.5"
            title={item.title ?? item.label}
            variant="secondary"
          >
            <span className="truncate">{item.label}</span>
            <button
              aria-label={t("inboxFilters.source.remove", {
                value: item.label,
              })}
              className="rounded-full p-0.5 outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onRemove(item.value)}
              type="button"
            >
              <XIcon aria-hidden className="size-3" />
            </button>
          </Badge>
        </li>
      ))}
    </ul>
  )
}

type PickerBodyProps = {
  isPending: boolean
  isError: boolean
  onRetry: () => void
  /** Shown once loading succeeded with no row; absent renders nothing (nothing to say truthfully). */
  emptyText?: string
  isEmpty: boolean
  hasNextPage?: boolean
  isFetchingNextPage?: boolean
  onLoadMore?: () => void
  children: ReactNode
}

/** The states of a value list: skeleton while loading (never the empty text), error with retry, empty, rows, load more. */
export function PickerBody({
  children,
  emptyText,
  hasNextPage,
  isEmpty,
  isError,
  isFetchingNextPage,
  isPending,
  onLoadMore,
  onRetry,
}: PickerBodyProps) {
  const t = useTranslations()
  if (isPending) {
    return <ListSkeleton />
  }
  if (isError) {
    return (
      <div
        className="flex flex-col items-center gap-2 py-6 text-center"
        role="alert"
      >
        <p className="text-destructive text-sm">
          {t("inboxFilters.source.loadValuesError")}
        </p>
        <Button onClick={onRetry} size="sm" type="button" variant="outline">
          {t("actions.retry")}
        </Button>
      </div>
    )
  }
  if (isEmpty) {
    return emptyText ? (
      <p className="px-2 py-6 text-center text-muted-foreground text-sm">
        {emptyText}
      </p>
    ) : null
  }
  return (
    <div className="flex flex-col gap-1">
      {children}
      {hasNextPage && (
        <Button
          className="mt-1"
          disabled={isFetchingNextPage}
          onClick={onLoadMore}
          type="button"
          variant="outline"
        >
          {t("actions.loadMore")}
        </Button>
      )}
    </div>
  )
}

type SourceFooterProps = {
  summary: string
  /** Why the draft cannot grow or what applying it does; short sentences under the buttons' row. */
  notes?: readonly string[]
  canClear: boolean
  onClear: () => void
  children: ReactNode
}

/** The row every tab ends with: the count, Clear, and the apply buttons (children). The notes scroll when they are many; the buttons never do. */
export function SourceFooter({
  canClear,
  children,
  notes,
  onClear,
  summary,
}: SourceFooterProps) {
  const t = useTranslations()
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t pt-3">
      {notes && notes.length > 0 && (
        <div className="flex max-h-20 flex-col gap-2 overflow-y-auto">
          {notes.map((note) => (
            <p className="text-muted-foreground text-xs" key={note}>
              {note}
            </p>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-muted-foreground text-sm">{summary}</span>
          <Button
            disabled={!canClear}
            onClick={onClear}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("actions.clear")}
          </Button>
        </div>
        <div className="flex gap-2">{children}</div>
      </div>
    </div>
  )
}
