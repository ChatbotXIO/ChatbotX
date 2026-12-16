"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  ArrowRightIcon,
  CalendarDaysIcon,
  EllipsisIcon,
  LayersIcon,
  ListIcon,
  Loader2Icon,
  MessageCircleIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import type { useExportFilteredComments } from "../hooks/use-export-filtered-comments"
import { MAX_EXPORT_POSTS } from "../lib/posts-list-input"

/** Search box, the "more actions" menu (merge, exports), the refresh button and the date range. */
export const PostsToolbar = ({
  exportComments,
  exportDisabled,
  exportTitle,
  from,
  isSyncing,
  noChannel,
  onFromChange,
  onOpenMerge,
  onSearchTextChange,
  onSync,
  onToChange,
  readOnly,
  searchText,
  to,
}: {
  exportComments: ReturnType<typeof useExportFilteredComments>
  exportDisabled: boolean
  exportTitle: string
  from: string | null
  isSyncing: boolean
  noChannel: boolean
  onFromChange: (value: string | null) => void
  onOpenMerge: () => void
  onSearchTextChange: (value: string) => void
  onSync: () => void
  onToChange: (value: string | null) => void
  readOnly: boolean
  searchText: string
  to: string | null
}) => {
  const t = useTranslations()
  return (
    <div className="space-y-4 rounded-2xl border bg-card p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative w-full sm:min-w-56 sm:max-w-md sm:flex-1">
          <SearchIcon className="absolute start-3 top-2 size-4 text-muted-foreground" />
          <Input
            className="h-8 rounded-lg border-0 bg-muted ps-9 shadow-none"
            onChange={(event) => onSearchTextChange(event.target.value)}
            placeholder={t("posts.searchPlaceholder")}
            value={searchText}
          />
        </div>
        <div className="flex w-full items-center gap-2 sm:ms-auto sm:w-auto">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={t("posts.moreActions")}
                  className="rounded-lg bg-muted"
                  size="icon-sm"
                  title={t("posts.moreActions")}
                  variant="ghost"
                >
                  {exportComments.isExporting ? (
                    <Loader2Icon className="animate-spin" />
                  ) : (
                    <EllipsisIcon />
                  )}
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuItem onClick={() => onOpenMerge()}>
                <LayersIcon />
                {t("posts.merge.title")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={exportDisabled || !exportComments.canExport}
                onClick={() => exportComments.run()}
                title={
                  exportComments.canExport
                    ? exportTitle
                    : t("posts.export.needsRange")
                }
              >
                <MessageCircleIcon />
                {t("posts.export.title", { count: MAX_EXPORT_POSTS })}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={exportDisabled}
                onClick={() => exportComments.runRows()}
                title={exportTitle}
              >
                <ListIcon />
                {t("posts.export.rowsTitle")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            aria-label={t("posts.sync.refresh")}
            className="rounded-lg bg-muted"
            disabled={isSyncing || readOnly || noChannel}
            onClick={onSync}
            size="icon-sm"
            title={t("posts.sync.refresh")}
            variant="ghost"
          >
            {isSyncing ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <RefreshCwIcon />
            )}
          </Button>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2 sm:h-8 sm:flex-none sm:flex-nowrap sm:py-0">
            <CalendarDaysIcon className="size-4 text-muted-foreground" />
            <input
              aria-label={t("posts.dateFrom")}
              className="min-w-0 flex-1 rounded-sm bg-transparent text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-32 sm:flex-none"
              max={to ?? undefined}
              onChange={(event) => onFromChange(event.target.value || null)}
              type="date"
              value={from ?? ""}
            />
            <ArrowRightIcon className="size-4 text-muted-foreground" />
            <input
              aria-label={t("posts.dateTo")}
              className="min-w-0 flex-1 rounded-sm bg-transparent text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-32 sm:flex-none"
              min={from ?? undefined}
              onChange={(event) => onToChange(event.target.value || null)}
              type="date"
              value={to ?? ""}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
