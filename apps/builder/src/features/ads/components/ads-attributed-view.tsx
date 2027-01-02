"use client"

import {
  type AttributedAdsRow,
  type AttributedAdsSortKey,
  MONEY_SORT_KEYS,
  type ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { DropdownMenuItem } from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Tabs, TabsList, TabsTrigger } from "@chatbotx.io/ui/components/ui/tabs"
import {
  type AdsEligibleChannelType,
  adsEligibleChannelTypes,
} from "@chatbotx.io/utils/channel"
import { useQuery } from "@tanstack/react-query"
import { DownloadIcon } from "lucide-react"
import Link from "next/link"
import { useLocale, useTranslations } from "next-intl"
import { useEffect } from "react"
import { FilterSelect } from "@/components/filter-select"
import { orpc } from "@/lib/orpc/query"
import {
  type AdsAttributedScope,
  useAdsAttributedScope,
} from "../hooks/use-ads-attributed-scope"
import { useAdsEntityControls } from "../hooks/use-ads-entity-controls"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"
import { useAdsViewPreferences } from "../hooks/use-ads-view-preferences"
import { adAccountLabel } from "../lib/ad-account-items"
import {
  formatAttributedRowName,
  isProvisionalRange,
  sortCurrencies,
} from "../lib/ads-attributed-report"
import { columnsFor, displayColumns } from "../lib/ads-columns"
import { levelNounKey } from "../lib/ads-level-noun"
import { buildAdsExportHref } from "../lib/build-ads-export-href"
import { buildClickedAdContactsHref } from "../lib/build-clicked-ad-contacts-href"
import { AdsAttributedFilters } from "./ads-attributed-filters"
import {
  AdsAttributedInfoTip,
  AdsCountedFromNotice,
  AdsMetaInsightsNotice,
  AdsNetworkCoverageNotice,
  AdsPerformanceMaxNotice,
  AdsTiktokNotice,
  AdsWholeDaysNotice,
} from "./ads-attributed-notices"
import { AdsAttributedTable } from "./ads-attributed-table"
import { AdsColumnsDrawer } from "./ads-columns-drawer"
import { InboxLinkAction } from "./ads-inbox-link-action"
import { AdsPageHeader } from "./ads-page-header"
import { AdsPageTabs } from "./ads-page-tabs"
import { AdsPrintFilterSummary } from "./ads-print-filter-summary"
import {
  ADS_PRINT_HIDE_CLASS,
  ADS_PRINT_PAGE_CLASS,
  AdsReportOutputActions,
} from "./ads-report-output-actions"
import { AdsReportPager } from "./ads-report-pager"
import {
  notCountedReason,
  PHONES_NOTE_KEYS,
  ProvisionalBadge,
  ReportMessage,
  ReportSkeleton,
} from "./ads-report-table-parts"
import {
  RetargetAudienceDialog,
  useRetargetDialogState,
} from "./ads-retarget-dialog"
import { AdRowMenu, CHANNEL_ROW_ACTIONS } from "./ads-row-menu"

const adsManagerUrl = (adAccountId: string, adId: string) =>
  `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${adAccountId.replace("act_", "")}&selected_ad_ids=${adId}`

/** The tabs, in the prototype's order. */
const LEVEL_TABS = ["campaign", "adSet", "ad"] as const
const isLevel = (value: unknown): value is (typeof LEVEL_TABS)[number] =>
  LEVEL_TABS.some((level) => level === value)

const isEligibleChannel = (
  channel: string | null,
): channel is AdsEligibleChannelType =>
  adsEligibleChannelTypes.safeParse(channel).success

/** A Meta ad the old Meta-only actions (Retarget, WhatsApp broadcast, Ads Manager) can act on. */
const metaAdIdOf = (row: AttributedAdsRow): string | null =>
  row.network === "meta" && row.adKey ? row.adKey : null

/**
 * The Ads page: our numbers per campaign, ad set or ad for every network
 * (newest click within 7 days, orders included), next to what each network
 * reports, from the private twin of `ads.getAttributedAds`. A campaign's name
 * opens its ad sets, an ad set's its ads (URL state: Back returns). The
 * columns are the member's own, saved on the server. No connection is
 * needed: a network that is not connected only leaves its own columns empty.
 */
export function AdsAttributedView({
  adsInboxOptions,
  canBroadcast,
  canExport,
  canManage,
  inboxOptions,
  workspaceCreatedAt,
  workspaceId,
  workspaceTimezone,
}: {
  /** Ads-eligible inboxes with their integration: what Retarget, the WhatsApp broadcast and the export act on. */
  adsInboxOptions: readonly AdsInboxOption[]
  canBroadcast: boolean
  canExport: boolean
  canManage: boolean
  /** Every inbox of the workspace, on any channel: the filters. */
  inboxOptions: readonly AdsFactReportInboxOption[]
  workspaceCreatedAt: Date
  workspaceId: string
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const locale = useLocale()
  const scope = useAdsAttributedScope(inboxOptions, workspaceTimezone)
  const { params, range, inboxIds } = scope
  const query = useQuery(
    orpc.adsAPI.getAttributedAds.queryOptions({
      // No placeholder: numbers of other filters must never show under these.
      input: { workspaceId, ...scope.input },
      retry: 1,
    }),
  )
  const accounts = useQuery(
    orpc.adsAPI.listReportingAdAccounts.queryOptions({
      input: { workspaceId },
    }),
  )
  const report = query.data
  const ready = report?.state === "ready" ? report : null
  const entityControls = useAdsEntityControls({
    workspaceId,
    report: ready,
    canManage,
  })
  const preferences = useAdsViewPreferences(workspaceId)

  // The old Meta-only actions take the ads-eligible inboxes; a selection with none of them (or another channel) has none.
  const channel = isEligibleChannel(params.channel) ? params.channel : undefined
  const actionInboxes = adsInboxOptions.filter((inbox) =>
    inboxIds.includes(inbox.id),
  )
  const actionsApply =
    (params.channel === null || channel !== undefined) &&
    (inboxIds.length === 0 || actionInboxes.length > 0)
  const broadcastAction =
    actionsApply && canManage && canBroadcast && channel
      ? CHANNEL_ROW_ACTIONS[channel]
      : undefined
  const metaConnected =
    ready?.networkCoverage.some(
      (entry) => entry.network === "meta" && entry.state !== "notConnected",
    ) ?? false
  const canRetarget = actionsApply && canManage && metaConnected
  const [retarget, setRetarget] = useRetargetDialogState({
    channel,
    inboxIds,
    selectionEmpty: !actionsApply,
  })

  const currencies = ready ? sortCurrencies(ready.totals) : []
  // `undefined`: the sort fits the report; else the currency to sort in
  // instead (`null`: none, back to the default sort).
  const sortCurrencyFit =
    ready &&
    MONEY_SORT_KEYS.has(scope.sort.key) &&
    params.sortCurrency &&
    !currencies.includes(params.sortCurrency)
      ? (currencies[0] ?? null)
      : undefined
  const { fitSortCurrency } = scope
  useEffect(() => {
    if (sortCurrencyFit !== undefined) {
      fitSortCurrency(sortCurrencyFit)
    }
  }, [sortCurrencyFit, fitSortCurrency])
  const onSort = (key: AttributedAdsSortKey) => {
    if (!MONEY_SORT_KEYS.has(key)) {
      scope.sortBy(key)
      return
    }
    const currency =
      params.sortCurrency && currencies.includes(params.sortCurrency)
        ? params.sortCurrency
        : currencies[0]
    scope.sortBy(key, currency)
  }

  const renderMenu = (row: AttributedAdsRow) => {
    const metaAdId = metaAdIdOf(row)
    const hasRetarget = canRetarget && metaAdId !== null
    const hasBroadcast = broadcastAction !== undefined && metaAdId !== null
    const managerUrl =
      metaAdId && row.adAccountId
        ? adsManagerUrl(row.adAccountId, metaAdId)
        : null
    const contactsHref =
      ready && row.network && !row.clickedContactsUnavailable
        ? buildClickedAdContactsHref({
            workspaceId,
            network: row.network,
            adKey: row.adKey,
            clickedAdKeys: row.clickedAdKeys,
            // An "Ad unknown" row is one per campaign its clicks carried; a
            // known ad's campaign is the network's, not the click's: any.
            ...(row.adKey === null ? { campaignId: row.campaignId } : {}),
            from: ready.effectiveRange.from,
            to: ready.effectiveRange.to,
            channel: params.channel,
            inboxIds,
          })
        : null
    if (
      !(
        hasRetarget ||
        hasBroadcast ||
        managerUrl ||
        contactsHref ||
        row.clickedContactsUnavailable
      )
    ) {
      return null
    }
    const name = formatAttributedRowName(row, "ad", t)
    return (
      <AdRowMenu
        adId={hasBroadcast ? (metaAdId ?? undefined) : undefined}
        broadcastAction={hasBroadcast ? broadcastAction : undefined}
        inboxes={actionInboxes}
        name={name}
        onRetarget={
          hasRetarget
            ? () => setRetarget({ adId: metaAdId, adName: row.name })
            : undefined
        }
        range={range}
        workspaceId={workspaceId}
      >
        {contactsHref ? (
          <DropdownMenuItem render={<Link href={contactsHref} />}>
            {t("ads.attributed.rowActions.seeContacts")}
          </DropdownMenuItem>
        ) : null}
        {row.clickedContactsUnavailable ? (
          <DropdownMenuItem disabled>
            {t("ads.attributed.rowActions.seeContactsUnavailable")}
          </DropdownMenuItem>
        ) : null}
        {managerUrl ? (
          <DropdownMenuItem
            render={
              <a href={managerUrl} rel="noopener noreferrer" target="_blank">
                {t("ads.performance.rowActions.viewOnMeta")}
              </a>
            }
          />
        ) : null}
      </AdRowMenu>
    )
  }

  // This status shows nothing, but other statuses have rows under the same filters: offer them.
  const hasRowsInOtherStatuses =
    ready !== null &&
    ready.totalCount === 0 &&
    params.status !== "all" &&
    ready.statusCounts.on +
      ready.statusCounts.off +
      ready.statusCounts.deleted +
      ready.statusCounts.unknown >
      0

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
          body={t("ads.time.error.body")}
          title={t("ads.time.error.title")}
        />
      )
    }
    if (!(report && preferences.isReady)) {
      return (
        <ReportSkeleton className="px-4" testId="ads-attributed-skeleton" />
      )
    }
    if (report.state === "tooLarge") {
      return (
        <ReportMessage
          body={t(`ads.attributed.tooLarge.${report.reason}`)}
          title={t("ads.attributed.tooLarge.title")}
        />
      )
    }
    if (
      report.totalCount === 0 &&
      !scope.hasFilters &&
      !hasRowsInOtherStatuses
    ) {
      // Nothing is counted at all (neither family has a start in the range): say so; a partly counted range is explained by its notice.
      return report.coverage.countedFrom || report.orderCoverage.countedFrom ? (
        <ReportMessage
          body={t("ads.time.empty.bodyNoFilters")}
          title={t("ads.time.empty.title")}
        />
      ) : (
        <ReportMessage
          body={notCountedReason(report.coverage, t, locale)}
          title={t("ads.attributed.notCountedTitle")}
        />
      )
    }
    return (
      <ReadyReport
        columns={columnsFor(preferences.columns, params.network)}
        currencies={currencies}
        entityControls={entityControls}
        network={params.network}
        noRows={
          hasRowsInOtherStatuses ? (
            <ReportMessage
              action={
                <Button
                  onClick={() => scope.setStatus("all")}
                  type="button"
                  variant="outline"
                >
                  {t("ads.attributed.statusFilter.showAll")}
                </Button>
              }
              body={t("ads.attributed.statusFilter.emptyBody")}
              title={t("ads.attributed.noMatch")}
            />
          ) : (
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
        onDrill={scope.drillInto}
        onPage={scope.setPage}
        onSort={onSort}
        perPage={params.perPage}
        renderMenu={report.level === "ad" ? renderMenu : undefined}
        report={report}
        sort={scope.sort}
        sortCurrency={
          MONEY_SORT_KEYS.has(scope.sort.key) && currencies.length > 1
            ? {
                value: params.sortCurrency ?? currencies[0] ?? "",
                onChange: scope.setSortCurrency,
              }
            : null
        }
      />
    )
  }

  return (
    <div className={ADS_PRINT_PAGE_CLASS}>
      <AdsPageHeader
        actions={
          <div
            className={`${ADS_PRINT_HIDE_CLASS} flex flex-wrap items-center gap-2`}
          >
            <AdsReportOutputActions
              input={
                ready && preferences.isReady
                  ? {
                      workspaceId,
                      tab: "attributed",
                      ...scope.input,
                      columns: displayColumns(
                        columnsFor(preferences.columns, params.network),
                      ),
                    }
                  : null
              }
            />
            {ready && actionsApply ? (
              <>
                {canExport ? (
                  <InboxLinkAction
                    hrefFor={(integrationId) =>
                      buildAdsExportHref({
                        workspaceId,
                        range,
                        timezone: ready.timezone,
                        channel,
                        integrationId,
                      })
                    }
                    inboxes={actionInboxes}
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
                    inboxes={actionInboxes}
                    label={t(broadcastAction.labelKey)}
                  />
                ) : null}
              </>
            ) : null}
          </div>
        }
        title={t("ads.nav.adPerformance")}
      />
      <div className={ADS_PRINT_HIDE_CLASS}>
        <AdsPageTabs active="ad-performance" workspaceId={workspaceId} />
      </div>
      <div className={ADS_PRINT_HIDE_CLASS}>
        <AdsAttributedFilters
          accounts={accounts}
          inboxOptions={inboxOptions}
          scope={scope}
          statusCounts={ready?.statusCounts ?? null}
          workspaceCreatedAt={workspaceCreatedAt}
          workspaceTimezone={workspaceTimezone}
        />
      </div>
      <AdsPrintFilterSummary
        adAccount={
          scope.adAccountId
            ? adAccountLabel(accounts.data?.data ?? [], scope.adAccountId)
            : null
        }
        channel={params.channel}
        inboxIds={scope.inboxIds}
        inboxOptions={inboxOptions}
        level={
          params.level === "adSet" && params.network === "google"
            ? t("ads.attributed.levels.adGroup")
            : t(`ads.attributed.levels.${params.level}`)
        }
        network={params.network}
        range={scope.range}
        search={params.q}
        status={params.status}
      />
      <div className={ADS_PRINT_HIDE_CLASS}>
        <AdsAttributedInfoTip isMeta={params.network === "meta"} />
      </div>
      {scope.rangeClamped ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("ads.overview.rangeClamped")}
        </p>
      ) : null}
      {ready ? <AdsWholeDaysNotice report={ready} /> : null}
      {ready ? <AdsCountedFromNotice report={ready} /> : null}
      {ready ? <AdsNetworkCoverageNotice report={ready} /> : null}
      {ready ? <AdsMetaInsightsNotice report={ready} /> : null}
      {ready ? <AdsPerformanceMaxNotice report={ready} /> : null}
      {ready ? <AdsTiktokNotice report={ready} /> : null}
      <Card>
        <CardContent
          aria-busy={query.isFetching}
          className="flex flex-col gap-3 px-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-4">
            <Tabs
              className={`${ADS_PRINT_HIDE_CLASS} min-w-0 max-w-full`}
              onValueChange={(value) => {
                if (isLevel(value)) {
                  scope.setLevel(value)
                }
              }}
              value={params.level}
            >
              <TabsList
                aria-label={t("ads.attributed.levels.label")}
                className="max-w-full overflow-x-auto rounded-lg px-4 shadow-none"
              >
                {LEVEL_TABS.map((level) => (
                  <TabsTrigger className="py-2" key={level} value={level}>
                    {level === "adSet" && params.network === "google"
                      ? t("ads.attributed.levels.adGroup")
                      : t(`ads.attributed.levels.${level}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <div className="flex flex-wrap items-center gap-2">
              {ready && isProvisionalRange(ready) ? (
                <ProvisionalBadge
                  hint={t("ads.time.provisionalHint")}
                  label={t("ads.time.provisional")}
                />
              ) : null}
              {/* Only once the saved columns are read: a change before would be lost. */}
              {preferences.isReady ? (
                <div className={ADS_PRINT_HIDE_CLASS}>
                  <AdsColumnsDrawer
                    columns={preferences.columns}
                    network={params.network}
                    onChange={preferences.saveColumns}
                  />
                </div>
              ) : null}
            </div>
          </div>
          <DrillPath report={ready} scope={scope} />
          <CreativeChip report={ready} scope={scope} />
          {content()}
        </CardContent>
      </Card>
      {canRetarget ? (
        <RetargetAudienceDialog
          channel={channel}
          dialog={retarget}
          inboxes={actionInboxes}
          onOpenChange={(open) => {
            if (!open) {
              setRetarget(null)
            }
          }}
          range={range}
          timezone={ready?.timezone ?? workspaceTimezone}
          workspaceId={workspaceId}
        />
      ) : null}
    </div>
  )
}

/** A ready report: the amount-sort currency when it has a choice, the table, the pager and the phones note. */
function ReadyReport({
  columns,
  currencies,
  entityControls,
  network,
  noRows,
  onDrill,
  onPage,
  onSort,
  perPage,
  renderMenu,
  report,
  sort,
  sortCurrency,
}: React.ComponentProps<typeof AdsAttributedTable> & {
  onPage: React.ComponentProps<typeof AdsReportPager>["onChange"]
  perPage: number
  report: ReadyAdsAttributedAds
  sortCurrency: { value: string; onChange: (currency: string) => void } | null
}) {
  const t = useTranslations()
  return (
    <>
      {sortCurrency ? (
        <div className={`${ADS_PRINT_HIDE_CLASS} flex justify-end px-4`}>
          <FilterSelect
            className="w-40"
            label={t("ads.attributed.sortCurrency")}
            onChange={sortCurrency.onChange}
            options={currencies.map((currency) => ({
              value: currency,
              label: currency,
            }))}
            size="default"
            value={sortCurrency.value}
          />
        </div>
      ) : null}
      <AdsAttributedTable
        columns={columns}
        currencies={currencies}
        entityControls={entityControls}
        network={network}
        noRows={noRows}
        onDrill={onDrill}
        onSort={onSort}
        renderMenu={renderMenu}
        report={report}
        sort={sort}
      />
      {report.totalCount > 0 ? (
        <div className={ADS_PRINT_HIDE_CLASS}>
          <AdsReportPager
            nounKey={levelNounKey(report.level, network)}
            onChange={onPage}
            perPage={perPage}
            report={report}
          />
        </div>
      ) : null}
      <p className="px-4 text-muted-foreground text-xs">
        {t(PHONES_NOTE_KEYS[report.phoneCountMode])}
      </p>
      {report.networkCoverage.some(
        (entry) => entry.metricBasis === "summedAds",
      ) ? (
        <p className="px-4 text-muted-foreground text-xs">
          {t("ads.attributed.summedAdsNote")}
        </p>
      ) : null}
    </>
  )
}

/**
 * The campaign and ad set drilled into, from the rows' own names (the URL
 * holds only ids), with "Show all" back to the whole level.
 */
function DrillPath({
  report,
  scope,
}: {
  report: ReadyAdsAttributedAds | null
  scope: AdsAttributedScope
}) {
  const t = useTranslations()
  const { campaignId, adSetId } = scope.params
  if (!(campaignId || adSetId)) {
    return null
  }
  const first = report?.rows[0]
  const parts = [
    campaignId ? (first?.campaignName ?? campaignId) : null,
    adSetId ? (first?.adSetName ?? adSetId) : null,
  ].filter((part): part is string => part !== null)
  return (
    <nav
      aria-label={t("ads.attributed.drill.label")}
      className="flex flex-wrap items-center gap-2 px-4 text-sm"
    >
      <span className="min-w-0 truncate font-medium">{parts.join(" › ")}</span>
      <Button
        className="h-auto p-0"
        onClick={scope.clearDrill}
        type="button"
        variant="link"
      >
        {t("ads.attributed.drill.clear")}
      </Button>
    </nav>
  )
}

/** The creative the ads are narrowed to (its name from the rows, else its id), with a way to remove it. */
function CreativeChip({
  report,
  scope,
}: {
  report: ReadyAdsAttributedAds | null
  scope: AdsAttributedScope
}) {
  const t = useTranslations()
  const { creativeId } = scope
  if (creativeId === null) {
    return null
  }
  const name = report?.rows.find((row) => row.creativeName)?.creativeName
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 text-sm">
      <span className="min-w-0 truncate font-medium">
        {t("ads.attributed.creativeChip", { name: name ?? creativeId })}
      </span>
      <Button
        className="h-auto p-0"
        onClick={scope.clearCreative}
        type="button"
        variant="link"
      >
        {t("ads.attributed.creativeChipClear")}
      </Button>
    </div>
  )
}
