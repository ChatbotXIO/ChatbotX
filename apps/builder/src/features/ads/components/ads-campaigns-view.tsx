"use client"

import type { CampaignTreeLevel } from "@chatbotx.io/business/ads-campaign-tree/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Table, TableBody } from "@chatbotx.io/ui/components/ui/table"
import { Tabs, TabsList, TabsTrigger } from "@chatbotx.io/ui/components/ui/tabs"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { useAdsCampaignsScope } from "../hooks/use-ads-campaigns-scope"
import {
  inventoryNoticeOf,
  inventorySyncSignature,
  isInventorySyncActive,
} from "../lib/ads-campaigns-sync-notice"
import { levelNounKey } from "../lib/ads-level-noun"
import { AdsCampaignsFilters } from "./ads-campaigns-filters"
import { AdsCampaignsHistoryButton } from "./ads-campaigns-history-button"
import { CampaignTreeRows } from "./ads-campaigns-rows"
import { AdsCampaignsTableHead } from "./ads-campaigns-table-head"
import { AdsCampaignsViewsMenu } from "./ads-campaigns-views-menu"
import { AdsHistoryViewerProvider } from "./ads-history-viewer"
import { AdsPageHeader } from "./ads-page-header"
import { AdsPageTabs } from "./ads-page-tabs"
import { AdsReportPager } from "./ads-report-pager"
import { ReportMessage, ReportSkeleton } from "./ads-report-table-parts"
import { AdsStagedChangesCard } from "./ads-staged-changes-card"

/** While a sync or a listing runs the health is read every few seconds; idle, slowly (as the sync card does). */
const ACTIVE_POLL_MS = 5000
const IDLE_POLL_MS = 60_000

const LEVELS = [
  "campaign",
  "adSet",
  "ad",
] as const satisfies readonly CampaignTreeLevel[]
const isLevel = (value: unknown): value is CampaignTreeLevel =>
  LEVELS.some((level) => level === value)

/**
 * The Campaigns tab of Ads: every campaign, ad set and ad of every network we
 * synced, from our own copy (no network call, no numbers: those are in the
 * Ads tab). One level at a time, filtered, sorted and paged on the server; a
 * row opens to what is inside it. It says when the copy is not whole yet.
 */
export function AdsCampaignsView({
  canManage,
  canSeeActors,
  userId,
  workspaceId,
}: {
  /** The member manages ads (`ads`): they may share a saved view and rename or change budgets. */
  canManage: boolean
  /** A workspace superAdmin: the history shows who made each change. */
  canSeeActors: boolean
  /** The signed-in member's user id. */
  userId: string
  workspaceId: string
}) {
  const t = useTranslations()
  const scope = useAdsCampaignsScope()
  const { params } = scope
  const query = useQuery(
    orpc.adsAPI.listCampaignTree.queryOptions({
      // No placeholder: rows of other filters must never show under these.
      input: { workspaceId, ...scope.input },
      retry: 1,
    }),
  )
  const health = useQuery({
    ...orpc.adsAPI.getSyncHealth.queryOptions({
      input: { workspaceId },
      retry: 1,
    }),
    refetchInterval: (healthQuery) =>
      isInventorySyncActive(healthQuery.state.data)
        ? ACTIVE_POLL_MS
        : IDLE_POLL_MS,
  })
  // The copy changes when a sync ends: read the list (and what is open) again then, not on the next click.
  const queryClient = useQueryClient()
  const syncSignature = inventorySyncSignature(health.data)
  const lastSignature = useRef(syncSignature)
  useEffect(() => {
    const previous = lastSignature.current
    lastSignature.current = syncSignature
    // The first health read is the baseline, not a change.
    if (previous !== "" && syncSignature !== previous) {
      queryClient.invalidateQueries({
        queryKey: orpc.adsAPI.listCampaignTree.key(),
      })
    }
  }, [syncSignature, queryClient])
  // The account filter must not flicker empty while another page loads.
  const [accounts, setAccounts] =
    useState<NonNullable<typeof query.data>["accounts"]>(null)
  useEffect(() => {
    if (query.data?.accounts) {
      setAccounts(query.data.accounts)
    }
  }, [query.data?.accounts])

  const data = query.data
  const notice =
    health.data && accounts ? inventoryNoticeOf(health.data, accounts) : "none"
  const nounKey = levelNounKey(params.level, params.network)

  const content = () => {
    if (query.isError) {
      return (
        <ReportMessage
          action={
            <Button
              onClick={() => query.refetch()}
              type="button"
              variant="outline"
            >
              {t("ads.time.error.retry")}
            </Button>
          }
          body={t("ads.campaigns.error.body")}
          title={t("ads.campaigns.error.title")}
        />
      )
    }
    if (!data) {
      return <ReportSkeleton className="px-4" testId="ads-campaigns-skeleton" />
    }
    if (data.total === 0 && health.isPending) {
      // What an empty list means depends on the sync: wait for it, with or without filters.
      return <ReportSkeleton className="px-4" testId="ads-campaigns-skeleton" />
    }
    if (data.total === 0 && notice === "firstSync") {
      // Before the first read an empty list is not "no campaigns".
      return (
        <ReportMessage
          body={t("ads.campaigns.firstSync.body")}
          title={t("ads.campaigns.firstSync.title")}
        />
      )
    }
    if (data.total === 0 && notice === "attention") {
      // Nothing to show and the sync is failing: the inventory is unknown, not empty.
      return (
        <ReportMessage
          action={
            <Button
              nativeButton={false}
              render={<Link href={`/space/${workspaceId}/ads/connections`} />}
              variant="outline"
            >
              {t("ads.campaigns.attentionLink")}
            </Button>
          }
          body={t("ads.campaigns.attention")}
          title={t("ads.campaigns.error.title")}
        />
      )
    }
    if (data.total === 0 && !scope.hasFilters) {
      return (
        <ReportMessage
          action={
            <Button
              nativeButton={false}
              render={<Link href={`/space/${workspaceId}/ads/connections`} />}
              variant="outline"
            >
              {t("ads.campaigns.empty.action")}
            </Button>
          }
          body={t("ads.campaigns.empty.body")}
          title={t("ads.campaigns.empty.title")}
        />
      )
    }
    if (data.total === 0) {
      return (
        <ReportMessage
          action={
            <Button
              onClick={scope.clearFilters}
              type="button"
              variant="outline"
            >
              {t("ads.performance.clearFilters")}
            </Button>
          }
          body={t("ads.overview.states.noMatch.body")}
          title={t("ads.attributed.noMatch")}
        />
      )
    }
    return (
      <>
        <Table>
          <caption className="sr-only">{t("ads.campaigns.caption")}</caption>
          <AdsCampaignsTableHead scope={scope} />
          <TableBody>
            {data.rows.map((row) => (
              <CampaignTreeRows
                canManage={canManage}
                columns={scope.visibleColumns}
                depth={0}
                key={row.id}
                row={row}
                workspaceId={workspaceId}
              />
            ))}
          </TableBody>
        </Table>
        <AdsReportPager
          nounKey={nounKey}
          onChange={scope.setPage}
          perPage={params.perPage}
          report={{
            page: data.page,
            perPage: data.perPage,
            totalCount: data.total,
            pageCount: Math.ceil(data.total / data.perPage),
          }}
        />
        <p className="px-4 text-muted-foreground text-xs">
          {t("ads.campaigns.insideNote")}
        </p>
      </>
    )
  }

  return (
    <AdsHistoryViewerProvider value={{ canSeeActors, me: userId }}>
      <AdsPageHeader title={t("ads.nav.adPerformance")} />
      <AdsPageTabs active="campaigns" workspaceId={workspaceId} />
      <AdsStagedChangesCard workspaceId={workspaceId} />
      <AdsCampaignsFilters accounts={accounts} scope={scope} />
      {notice === "attention" ? (
        <p className="text-sm" role="status">
          {t("ads.campaigns.attention")}{" "}
          <Link
            className="underline"
            href={`/space/${workspaceId}/ads/connections`}
          >
            {t("ads.campaigns.attentionLink")}
          </Link>
        </p>
      ) : null}
      {accounts &&
      params.adAccountId &&
      !accounts.some(
        (account) => account.adAccountId === params.adAccountId,
      ) ? (
        <p className="text-sm" role="status">
          {t("ads.campaigns.views.accountGone", {
            account: params.adAccountId,
          })}
        </p>
      ) : null}
      <Card>
        <CardContent
          aria-busy={query.isFetching}
          className="flex flex-col gap-3 px-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-4">
            <Tabs
              className="min-w-0 max-w-full"
              onValueChange={(value) => {
                if (isLevel(value)) {
                  scope.setLevel(value)
                }
              }}
              value={params.level}
            >
              <TabsList
                aria-label={t("ads.attributed.levels.label")}
                className="h-auto max-w-full rounded-lg px-4 shadow-none [&>div]:flex-wrap [&>div]:gap-x-4"
              >
                {LEVELS.map((level) => (
                  <TabsTrigger className="py-2" key={level} value={level}>
                    {level === "adSet" && params.network === "google"
                      ? t("ads.attributed.levels.adGroup")
                      : t(`ads.attributed.levels.${level}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <div className="flex items-center gap-2">
              <AdsCampaignsHistoryButton
                scope={scope}
                workspaceId={workspaceId}
              />
              <AdsCampaignsViewsMenu
                canManage={canManage}
                scope={scope}
                workspaceId={workspaceId}
              />
            </div>
          </div>
          {content()}
        </CardContent>
      </Card>
    </AdsHistoryViewerProvider>
  )
}
