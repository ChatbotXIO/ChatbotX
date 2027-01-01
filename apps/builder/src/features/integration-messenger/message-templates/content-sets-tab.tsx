"use client"

import type { ContentSetCoverageFilter } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { PencilIcon, SearchIcon } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useDebouncedValue } from "@/hooks/use-debounced-value"
import { orpc } from "@/lib/orpc/query"
import { ContentSetsEditor } from "./content-sets-editor"
import { templateExcerpt } from "./lib/content-sets"
import type { MessengerTemplateContentSetsOverviewRowResource } from "./schema/query"
import { TruncatedText } from "./truncated-text"

type ContentSetRow = MessengerTemplateContentSetsOverviewRowResource

type ContentSetsTabProps = {
  integrationMessenger: { id: string; workspaceId: string }
}

const filters: ContentSetCoverageFilter[] = ["all", "none", "partial", "full"]
const filterLabelKeys: Record<ContentSetCoverageFilter, string> = {
  all: "messenger.messageTemplate.contentSets.filters.all",
  none: "messenger.messageTemplate.contentSets.filters.none",
  partial: "messenger.messageTemplate.contentSets.filters.partial",
  full: "messenger.messageTemplate.contentSets.filters.full",
}
/** The list's columns, in order; the last one holds the actions. */
const columns: { labelKey: string; alignRight?: boolean }[] = [
  { labelKey: "messenger.messageTemplate.contentSets.columns.template" },
  { labelKey: "messenger.messageTemplate.contentSets.columns.content" },
  { labelKey: "messenger.messageTemplate.contentSets.columns.pages" },
  { labelKey: "messenger.messageTemplate.contentSets.columns.sets" },
  { labelKey: "messenger.messageTemplate.contentSets.columns.filled" },
  {
    labelKey: "messenger.messageTemplate.contentSets.columns.actions",
    alignRight: true,
  },
]
const PAGE_SIZE = 10
const SEARCH_DEBOUNCE_MS = 300

/** Grey blocks in the shape of the list, shown while it loads (never "no templates"). */
export function ContentSetSkeleton() {
  return (
    <div className="flex flex-col gap-3" data-testid="content-set-skeleton">
      <Skeleton className="h-10 w-full max-w-sm" />
      {[1, 2, 3, 4].map((key) => (
        <Skeleton className="h-20 w-full" key={key} />
      ))}
    </div>
  )
}

function CoverageCell({ row }: { row: ContentSetRow }) {
  const t = useTranslations()
  const mixed = t("messenger.messageTemplate.contentSets.mixedBadge")
  return (
    <div className="flex min-w-32 flex-col gap-1.5">
      <div className="flex items-center gap-1.5 text-sm">
        <span>
          {row.coverage === "none"
            ? t("messenger.messageTemplate.contentSets.coverageNone")
            : t("messenger.messageTemplate.contentSets.coverage", {
                filled: row.filledCount,
                total: row.pageCount,
              })}
        </span>
        {row.hasMixedValues && (
          <Tooltip>
            <TooltipTrigger
              render={
                <PencilIcon
                  aria-label={mixed}
                  className="size-3.5 shrink-0 text-violet-600"
                  role="img"
                />
              }
            />
            <TooltipContent>{mixed}</TooltipContent>
          </Tooltip>
        )}
      </div>
      <Progress
        aria-hidden="true"
        className="h-1.5"
        value={
          row.pageCount === 0 ? 0 : (row.filledCount / row.pageCount) * 100
        }
      />
    </div>
  )
}

function ContentSetListRow({
  row,
  onOpen,
}: {
  row: ContentSetRow
  onOpen: () => void
}) {
  const t = useTranslations()
  const fillable = row.parameters.length > 0
  const noFields = t("messenger.messageTemplate.contentSets.noFields")
  const openLabel = t("messenger.messageTemplate.contentSets.fillAction", {
    name: row.name,
  })
  return (
    <TableRow>
      <TableCell className="max-w-56">
        <span className="flex min-w-0 items-center gap-2 font-medium">
          <TruncatedText text={row.name} />
          <Badge className="shrink-0" variant="outline">
            {row.language}
          </Badge>
          {row.hasOtherVersions && (
            <Badge className="shrink-0" variant="outline">
              {t("messenger.messageTemplate.contentSets.otherVersions")}
            </Badge>
          )}
        </span>
      </TableCell>
      <TableCell className="max-w-72 text-muted-foreground">
        <TruncatedText text={templateExcerpt(row.components) || "—"} />
      </TableCell>
      <TableCell>{row.pageCount}</TableCell>
      <TableCell className="max-w-48 text-muted-foreground">
        <TruncatedText text={row.setNames.join(", ") || "—"} />
      </TableCell>
      <TableCell>
        {fillable ? (
          <CoverageCell row={row} />
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={<span className="text-muted-foreground">—</span>}
            />
            <TooltipContent>{noFields}</TooltipContent>
          </Tooltip>
        )}
      </TableCell>
      <TableCell>
        <span className="flex justify-end">
          {fillable && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    aria-label={openLabel}
                    onClick={onOpen}
                    size="icon"
                    type="button"
                    variant="ghost"
                  >
                    <PencilIcon />
                  </Button>
                }
              />
              <TooltipContent>{openLabel}</TooltipContent>
            </Tooltip>
          )}
        </span>
      </TableCell>
    </TableRow>
  )
}

export function ContentSetsTab({ integrationMessenger }: ContentSetsTabProps) {
  const t = useTranslations()
  const pathname = usePathname()
  const [filter, setFilter] = useState<ContentSetCoverageFilter>("all")
  const [searchText, setSearchText] = useState("")
  const [page, setPage] = useState(1)
  // The opened row itself, so a save or delete that moves it out of the filtered
  // list does not unmount its editor.
  const [openRow, setOpenRow] = useState<ContentSetRow | null>(null)
  const search = useDebouncedValue(searchText.trim(), SEARCH_DEBOUNCE_MS)

  const overview = useQuery(
    orpc.messengerMessageTemplateAPIs.listMessengerTemplateContentSetsOverviewInternalAPI.queryOptions(
      {
        input: {
          workspaceId: integrationMessenger.workspaceId,
          integrationMessengerId: integrationMessenger.id,
          search: search || undefined,
          filter,
          page,
          perPage: PAGE_SIZE,
        },
        placeholderData: keepPreviousData,
      },
    ),
  )

  const changeFilter = (next: ContentSetCoverageFilter) => {
    setFilter(next)
    setPage(1)
  }
  const isFiltered = filter !== "all" || search !== ""

  if (overview.isPending) {
    return <ContentSetSkeleton />
  }

  if (overview.isError) {
    return (
      <div
        className="flex flex-col items-start gap-3 rounded-lg border p-6"
        role="alert"
      >
        <p className="text-sm">
          {t("messenger.messageTemplate.contentSets.listError")}
        </p>
        <Button onClick={() => overview.refetch()} size="sm" variant="outline">
          {t("messenger.messageTemplate.contentSets.retry")}
        </Button>
      </div>
    )
  }

  const { rows, pageCount, counts } = overview.data

  if (counts.all === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed p-10 text-center">
        <p className="max-w-md text-muted-foreground text-sm">
          {t("messenger.messageTemplate.contentSets.empty")}
        </p>
        <Button
          nativeButton={false}
          render={<Link href={pathname} replace />}
          variant="outline"
        >
          {t("messenger.messageTemplate.contentSets.emptyAction")}
        </Button>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="font-semibold text-lg">
          {t("messenger.messageTemplate.contentSets.title")}
        </h2>
        <p className="max-w-3xl text-muted-foreground text-sm">
          {t("messenger.messageTemplate.contentSets.description")}
        </p>
      </header>

      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <div className="relative block md:w-80">
          <SearchIcon
            aria-hidden="true"
            className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label={t("messenger.messageTemplate.contentSets.searchLabel")}
            className="ps-9"
            onChange={(event) => {
              setSearchText(event.target.value)
              setPage(1)
            }}
            placeholder={t(
              "messenger.messageTemplate.contentSets.searchPlaceholder",
            )}
            value={searchText}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {filters.map((key) => (
            <Button
              aria-pressed={filter === key}
              className={cn(filter === key && "border-foreground")}
              key={key}
              onClick={() => changeFilter(key)}
              size="sm"
              variant={filter === key ? "default" : "outline"}
            >
              {t(filterLabelKeys[key])}
              <span className="ms-1.5 opacity-70">{counts[key]}</span>
            </Button>
          ))}
        </div>
      </div>

      {rows.length === 0 && isFiltered ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed p-8 text-center">
          <p className="text-muted-foreground text-sm">
            {t("messenger.messageTemplate.contentSets.noMatch")}
          </p>
          <Button
            onClick={() => {
              setFilter("all")
              setSearchText("")
              setPage(1)
            }}
            size="sm"
            variant="outline"
          >
            {t("messenger.messageTemplate.contentSets.clearFilters")}
          </Button>
        </div>
      ) : (
        <div className="rounded-lg border">
          <Table className="min-w-[760px]">
            <TableHeader>
              <TableRow>
                {columns.map((column) => (
                  <TableHead
                    className={column.alignRight ? "text-right" : undefined}
                    key={column.labelKey}
                  >
                    {t(column.labelKey)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <ContentSetListRow
                  key={row.templateId}
                  onOpen={() => setOpenRow(row)}
                  row={row}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {pageCount > 1 && (
        <nav
          aria-label={t(
            "messenger.messageTemplate.contentSets.paginationLabel",
          )}
          className="flex items-center justify-end gap-2"
        >
          <Button
            disabled={page <= 1}
            onClick={() => setPage((current) => current - 1)}
            size="sm"
            variant="outline"
          >
            {t("messenger.messageTemplate.contentSets.previous")}
          </Button>
          <span className="text-muted-foreground text-sm">
            {page}/{pageCount}
          </span>
          <Button
            disabled={page >= pageCount}
            onClick={() => setPage((current) => current + 1)}
            size="sm"
            variant="outline"
          >
            {t("messenger.messageTemplate.contentSets.next")}
          </Button>
        </nav>
      )}

      <p className="text-muted-foreground text-xs">
        {t("messenger.messageTemplate.contentSets.footnote")}
      </p>

      {openRow && (
        <ContentSetsEditor
          integrationMessenger={integrationMessenger}
          key={openRow.templateId}
          onClose={() => setOpenRow(null)}
          row={openRow}
        />
      )}
    </div>
  )
}
