"use client"

import {
  adStatusSchema,
  MAX_SEARCH_LENGTH,
} from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useDebouncedCallback } from "@chatbotx.io/ui/hooks/use-debounced-callback"
import { DownloadIcon, InfoIcon, SearchIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { FilterSelect } from "@/components/filter-select"
import { useAdsReportPage } from "../hooks/use-ads-report-page"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"
import { buildAdsExportHref } from "../lib/build-ads-export-href"
import { hasNoAds } from "../lib/report-outcome"
import { PER_PAGE_OPTIONS } from "../schema/ads-overview-search-params"
import { ConversationsFallbackTable } from "./ads-conversations-fallback"
import { AdConversationsTable } from "./ads-conversations-table"
import { AdsPageHeader } from "./ads-page-header"
import { AdsPerformanceTable, STATUS_DISPLAY } from "./ads-performance-table"
import { AdsReportPageTop } from "./ads-report-page-top"
import { CHANNEL_ROW_ACTIONS } from "./ads-row-menu"

const SEARCH_DEBOUNCE_MS = 300
const ALL_STATUSES = "all"
const TABLE_SKELETON_ROWS = ["a", "b", "c", "d", "e", "f"] as const

/**
 * A header link: one link for the channel or the one selected inbox, a dropdown
 * with one item per inbox when several are selected (each link acts on one
 * inbox, never more than the selection).
 */
function InboxLinkAction({
  hrefFor,
  inboxes,
  label,
}: {
  hrefFor: (integrationId?: string) => string
  inboxes: readonly AdsInboxOption[]
  label: React.ReactNode
}) {
  if (inboxes.length > 1) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button type="button" variant="outline" />}
        >
          {label}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {inboxes.map((inbox) => (
            <DropdownMenuItem
              key={inbox.id}
              render={<Link href={hrefFor(inbox.integrationId)} />}
            >
              {inbox.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }
  return (
    <Link
      className={buttonVariants({ variant: "outline" })}
      href={hrefFor(inboxes[0]?.integrationId)}
    >
      {label}
    </Link>
  )
}

export function AdsPerformanceView({
  canBroadcast,
  canExport,
  canManage,
  inboxOptions,
  workspaceCreatedAt,
  workspaceId,
  workspaceTimezone,
}: {
  canBroadcast: boolean
  canExport: boolean
  canManage: boolean
  /** Ads-eligible inboxes of the workspace, for the Inbox filter. */
  inboxOptions: readonly AdsInboxOption[]
  workspaceCreatedAt: Date
  workspaceId: string
  /** The timezone the reads take days in when no report or ad account names one. */
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const page = useAdsReportPage({
    canManage,
    inboxOptions,
    workspaceId,
    workspaceTimezone,
    // An inbox filter narrows the ads like search does: an empty result is "no match", never "no ads yet".
    emptyBlockOf: (candidate, { inboxIds, params }) =>
      hasNoAds(candidate) &&
      !(
        params.q ||
        params.status ||
        params.onlyConversations ||
        inboxIds.length > 0
      )
        ? "noAds"
        : null,
    tableInput: ({ params }) => ({
      withConversationsOnly: params.onlyConversations,
      search: params.q ?? undefined,
      statuses: params.status ? [params.status] : undefined,
      sortBy: params.sort,
      sortDirection: params.dir,
      page: params.page,
      perPage: params.perPage,
      snapshotId: params.snapshotId ?? undefined,
    }),
  })
  const {
    canRetarget,
    outcome,
    ready,
    report,
    scope,
    setRetarget,
    showConversationsFallback,
    timezone,
  } = page
  const { channel, inboxIds, params, range, selectedInboxes, setParams } = scope
  const [search, setSearch] = useState(params.q ?? "")
  const lastCommittedSearch = useRef(params.q)
  const snapshotId = ready?.snapshotId ?? null
  const broadcastAction =
    canManage && canBroadcast && channel
      ? CHANNEL_ROW_ACTIONS[channel]
      : undefined

  /** Table params keep the snapshot (paging, sorting and searching cost no Meta call) and restart at page 1 unless the page is what changed. */
  const setTable = (patch: Partial<typeof params>) =>
    setParams({ page: 1, ...patch, snapshotId })
  const commitSearch = useDebouncedCallback((value: string) => {
    const next = value.trim() || null
    lastCommittedSearch.current = next
    setTable({ q: next })
  }, SEARCH_DEBOUNCE_MS)
  const clearFilters = () => {
    // A search typed just before would otherwise commit after the reset.
    commitSearch.cancel()
    setSearch("")
    lastCommittedSearch.current = null
    setTable({
      q: null,
      status: null,
      onlyConversations: false,
      inboxIds: [],
      // The channel shown may only be derived from the inboxes: keep it.
      channel: channel ?? null,
    })
  }

  // Back/forward and deep links change `q` outside this input; never clobber typing it just committed.
  useEffect(() => {
    if (params.q !== lastCommittedSearch.current) {
      // The URL moved on its own (back/forward, a link): a pending commit is stale.
      commitSearch.cancel()
      lastCommittedSearch.current = params.q
      setSearch(params.q ?? "")
    }
  }, [params.q, commitSearch])

  const statusItems: {
    value: typeof ALL_STATUSES | NonNullable<typeof params.status>
    label: string
  }[] = [
    { value: ALL_STATUSES, label: t("ads.performance.statusFilter.all") },
    ...adStatusSchema.options.map((value) => ({
      value,
      label: t(STATUS_DISPLAY[value].labelKey),
    })),
  ]
  const perPageItems = PER_PAGE_OPTIONS.map((size) => ({
    value: String(size),
    label: t("ads.performance.pager.perPage", { count: size }),
  }))
  const pageCount = Math.max(1, ready?.pageCount ?? 1)

  return (
    <>
      <AdsPageHeader
        actions={
          outcome.kind === "ready" || showConversationsFallback ? (
            <>
              {canExport ? (
                <InboxLinkAction
                  hrefFor={(integrationId) =>
                    buildAdsExportHref({
                      workspaceId,
                      range,
                      timezone,
                      channel,
                      integrationId,
                    })
                  }
                  inboxes={selectedInboxes}
                  label={
                    <>
                      <DownloadIcon aria-hidden="true" />
                      {t("ads.analytics.export.conversations")}
                    </>
                  }
                />
              ) : null}
              {broadcastAction ? (
                <InboxLinkAction
                  hrefFor={(integrationId) =>
                    broadcastAction.href({
                      integrationId,
                      range,
                      workspaceId,
                    })
                  }
                  inboxes={selectedInboxes}
                  label={t(broadcastAction.labelKey)}
                />
              ) : null}
            </>
          ) : null
        }
        title={t("ads.nav.adPerformance")}
      />
      <AdsReportPageTop
        page={page}
        returnTo="adsPerformance"
        workspaceCreatedAt={workspaceCreatedAt}
      >
        {showConversationsFallback ? (
          <ConversationsFallbackTable
            broadcastAction={broadcastAction}
            channel={channel}
            inboxes={selectedInboxes}
            inboxIds={inboxIds}
            onRetarget={
              canRetarget
                ? (adId) => setRetarget({ adId, adName: null })
                : undefined
            }
            range={range}
            timezone={timezone}
            workspaceId={workspaceId}
          />
        ) : null}
      </AdsReportPageTop>
      {outcome.kind === "blocked" ? null : (
        <>
          <search className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-64 flex-1 basis-80">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                aria-label={t("ads.performance.search.placeholder")}
                className="h-10 pl-9 text-base md:text-base"
                maxLength={MAX_SEARCH_LENGTH}
                onChange={(event) => {
                  setSearch(event.target.value)
                  commitSearch(event.target.value)
                }}
                placeholder={t("ads.performance.search.placeholder")}
                type="search"
                value={search}
              />
            </div>
            <FilterSelect
              className="h-10 w-full sm:w-52"
              label={t("ads.performance.table.status")}
              onChange={(value) =>
                setTable({ status: value === ALL_STATUSES ? null : value })
              }
              options={statusItems}
              size="default"
              value={params.status ?? ALL_STATUSES}
            />
            <Label className="min-h-10 cursor-pointer gap-2 text-sm">
              <Switch
                checked={params.onlyConversations}
                onCheckedChange={(checked) =>
                  setTable({ onlyConversations: checked })
                }
              />
              {t("ads.performance.onlyConversations")}
            </Label>
          </search>
          <Card>
            <CardContent
              aria-busy={report.isPlaceholderData}
              className="flex flex-col gap-3 px-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 px-4">
                <div className="flex items-center gap-1.5">
                  <h2 className="font-medium text-base">
                    {t("ads.performance.table.title")}
                  </h2>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          aria-label={t("ads.performance.table.tooltipAria")}
                          className="rounded-full text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
                          type="button"
                        />
                      }
                    >
                      <InfoIcon aria-hidden="true" className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent className="max-w-xs">
                      {t("ads.performance.table.tooltip")}
                    </TooltipContent>
                  </Tooltip>
                </div>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-sm">
                  <li className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="size-2.5 rounded-[2px] border border-blue-700 bg-blue-50 dark:border-blue-300 dark:bg-blue-950"
                    />
                    {t("ads.overview.groups.facebook")}
                  </li>
                  <li className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="size-2.5 rounded-[2px] border bg-background"
                    />
                    {t("ads.overview.groups.conversations")}
                  </li>
                </ul>
              </div>
              {ready ? (
                <AdsPerformanceTable
                  broadcastAction={broadcastAction}
                  inboxes={selectedInboxes}
                  noMatch={
                    <div className="flex flex-col items-center gap-2 py-6 text-center">
                      <p className="font-medium">
                        {t("ads.overview.states.noMatch.title")}
                      </p>
                      <p className="text-muted-foreground text-sm">
                        {t("ads.overview.states.noMatch.body")}
                      </p>
                      <Button
                        onClick={clearFilters}
                        type="button"
                        variant="outline"
                      >
                        {t("ads.performance.clearFilters")}
                      </Button>
                    </div>
                  }
                  onRetarget={
                    canRetarget
                      ? (row) =>
                          setRetarget({ adId: row.adId, adName: row.adName })
                      : undefined
                  }
                  onSort={(key) =>
                    setTable({
                      sort: key,
                      dir:
                        params.sort === key && params.dir === "desc"
                          ? "asc"
                          : "desc",
                    })
                  }
                  range={range}
                  report={ready}
                  sort={{ key: params.sort, direction: params.dir }}
                  workspaceId={workspaceId}
                />
              ) : (
                <div aria-busy="true" className="flex flex-col gap-2 px-4">
                  {TABLE_SKELETON_ROWS.map((key) => (
                    <Skeleton className="h-10 w-full" key={key} />
                  ))}
                </div>
              )}
              {ready && ready.totalCount > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 text-sm">
                  <span className="text-muted-foreground">
                    {t("ads.performance.pager.range", {
                      from: (ready.page - 1) * ready.perPage + 1,
                      to: Math.min(
                        ready.page * ready.perPage,
                        ready.totalCount,
                      ),
                      total: ready.totalCount,
                    })}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <FilterSelect
                      className="w-40"
                      label={t("ads.performance.pager.perPageAria")}
                      onChange={(value) =>
                        setTable({
                          perPage: Number(
                            value,
                          ) as (typeof PER_PAGE_OPTIONS)[number],
                        })
                      }
                      options={perPageItems}
                      size="default"
                      value={String(params.perPage)}
                    />
                    <Button
                      disabled={ready.page <= 1}
                      onClick={() => setTable({ page: ready.page - 1 })}
                      type="button"
                      variant="outline"
                    >
                      {t("ads.performance.pager.previous")}
                    </Button>
                    <span aria-live="polite">
                      {t("ads.performance.pager.page", {
                        page: ready.page,
                        pages: pageCount,
                      })}
                    </span>
                    <Button
                      disabled={ready.page >= pageCount}
                      onClick={() => setTable({ page: ready.page + 1 })}
                      type="button"
                      variant="outline"
                    >
                      {t("ads.performance.pager.next")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>
          {ready &&
          ready.page === 1 &&
          !params.q &&
          !params.status &&
          ready.otherAds.ads.length > 0 ? (
            <AdConversationsTable
              broadcastAction={broadcastAction}
              inboxes={selectedInboxes}
              note={t("ads.performance.otherAds.hint")}
              onRetarget={
                canRetarget
                  ? (adId) => setRetarget({ adId, adName: null })
                  : undefined
              }
              range={range}
              rows={ready.otherAds.ads}
              title={t("ads.performance.otherAds.title")}
              workspaceId={workspaceId}
            />
          ) : null}
        </>
      )}
    </>
  )
}
