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
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"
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
import { useAdsAttributedScope } from "../hooks/use-ads-attributed-scope"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"
import {
  formatAttributedRowName,
  isProvisionalRange,
  sortCurrencies,
} from "../lib/ads-attributed-report"
import { buildAdsExportHref } from "../lib/build-ads-export-href"
import { buildClickedAdContactsHref } from "../lib/build-clicked-ad-contacts-href"
import { AdsAttributedFilters } from "./ads-attributed-filters"
import {
  AdsAttributedInfoTip,
  AdsNetworkCoverageNotice,
  AdsWholeDaysNotice,
} from "./ads-attributed-notices"
import { AdsAttributedTable } from "./ads-attributed-table"
import { InboxLinkAction } from "./ads-inbox-link-action"
import { AdsPageHeader } from "./ads-page-header"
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

const isEligibleChannel = (
  channel: string | null,
): channel is AdsEligibleChannelType =>
  adsEligibleChannelTypes.safeParse(channel).success

/** A Meta ad the old Meta-only actions (Retarget, WhatsApp broadcast, Ads Manager) can act on. */
const metaAdIdOf = (row: AttributedAdsRow): string | null =>
  row.network === "meta" && row.adKey ? row.adKey : null

/**
 * The Ads page: our numbers per ad or per campaign for every network (newest
 * click within 7 days, orders included), next to what each network reports,
 * from the private twin of `ads.getAttributedAds`. No connection is needed:
 * a network that is not connected only leaves its own columns empty.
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
  const report = query.data
  const ready = report?.state === "ready" ? report : null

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
      ready && row.network
        ? buildClickedAdContactsHref({
            workspaceId,
            network: row.network,
            adKey: row.adKey,
            // An "Ad unknown" row is one per campaign its clicks carried; a
            // known ad's campaign is the network's, not the click's: any.
            ...(row.adKey === null ? { campaignId: row.campaignId } : {}),
            from: ready.effectiveRange.from,
            to: ready.effectiveRange.to,
            channel: params.channel,
            inboxIds,
          })
        : null
    if (!(hasRetarget || hasBroadcast || managerUrl || contactsHref)) {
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
    if (!report) {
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
    if (report.totalCount === 0 && !scope.hasFilters) {
      return report.coverage.complete ? (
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
        currencies={currencies}
        network={params.network}
        noRows={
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
        }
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
    <>
      <AdsPageHeader
        actions={
          ready && actionsApply ? (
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
                    broadcastAction.href({ integrationId, range, workspaceId })
                  }
                  inboxes={actionInboxes}
                  label={t(broadcastAction.labelKey)}
                />
              ) : null}
            </>
          ) : null
        }
        title={t("ads.nav.adPerformance")}
      />
      <AdsAttributedFilters
        inboxOptions={inboxOptions}
        scope={scope}
        workspaceCreatedAt={workspaceCreatedAt}
        workspaceTimezone={workspaceTimezone}
      />
      <AdsAttributedInfoTip />
      {scope.rangeClamped ? (
        <p className="text-muted-foreground text-sm" role="status">
          {t("ads.overview.rangeClamped")}
        </p>
      ) : null}
      {ready ? <AdsWholeDaysNotice report={ready} /> : null}
      {ready ? <AdsNetworkCoverageNotice report={ready} /> : null}
      <Card>
        <CardContent
          aria-busy={query.isFetching}
          className="flex flex-col gap-3 px-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-4">
            {/* The same compact segmented control as the Time page's Day | Hour. */}
            <ToggleGroup
              aria-label={t("ads.attributed.levels.label")}
              onValueChange={(values) => {
                const next = values.find(
                  (value) => value === "ad" || value === "campaign",
                )
                if (next) {
                  scope.setLevel(next)
                }
              }}
              value={[params.level]}
              variant="outline"
            >
              <ToggleGroupItem value="ad">
                {t("ads.attributed.levels.ad")}
              </ToggleGroupItem>
              <ToggleGroupItem value="campaign">
                {t("ads.attributed.levels.campaign")}
              </ToggleGroupItem>
            </ToggleGroup>
            {ready && isProvisionalRange(ready) ? (
              <ProvisionalBadge
                hint={t("ads.time.provisionalHint")}
                label={t("ads.time.provisional")}
              />
            ) : null}
          </div>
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
    </>
  )
}

/** A ready report: the amount-sort currency when it has a choice, the table, the pager and the phones note. */
function ReadyReport({
  currencies,
  network,
  noRows,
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
        <div className="flex justify-end px-4">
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
        currencies={currencies}
        network={network}
        noRows={noRows}
        onSort={onSort}
        renderMenu={renderMenu}
        report={report}
        sort={sort}
      />
      {report.totalCount > 0 ? (
        <AdsReportPager onChange={onPage} perPage={perPage} report={report} />
      ) : null}
      <p className="px-4 text-muted-foreground text-xs">
        {t(PHONES_NOTE_KEYS[report.phoneCountMode])}
      </p>
    </>
  )
}
