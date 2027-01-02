"use client"

import { MAX_SEARCH_LENGTH } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type { ReportingAdAccounts } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import {
  ATTRIBUTED_STATUS_FILTERS,
  type ReadyAdsAttributedAds,
} from "@chatbotx.io/business/ads-attribution/attributed-ads-schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import type { UseQueryResult } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { FilterSelect } from "@/components/filter-select"
import type { AdsAttributedScope } from "../hooks/use-ads-attributed-scope"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import { adAccountItems } from "../lib/ad-account-items"
import { ATTRIBUTED_STATUS_LABEL_KEYS } from "../lib/ads-attributed-report"
import {
  AdsDateRangeFilter,
  AdsMoreFilters,
  AdsNetworkSelect,
} from "./ads-report-filter-parts"
import { AdsSearchInput } from "./ads-search-input"

const ALL = "all"

/** The slice of the ad accounts query the picker reads. */
type AdAccountsQuery = Pick<
  UseQueryResult<ReportingAdAccounts>,
  "data" | "isError" | "isPending"
>

/** The Ads page's filters in one row: search, network, ad account, status, dates and "Filters (n)" (channel, inboxes of any channel, only with conversations). */
export function AdsAttributedFilters({
  accounts,
  inboxOptions,
  scope,
  statusCounts,
  workspaceCreatedAt,
  workspaceTimezone,
}: {
  /** The workspace's Meta ad accounts (the picker's choices). */
  accounts: AdAccountsQuery
  inboxOptions: readonly AdsFactReportInboxOption[]
  scope: AdsAttributedScope
  /** The ready report's counts; null until one is there: the choices then show no count. */
  statusCounts: ReadyAdsAttributedAds["statusCounts"] | null
  workspaceCreatedAt: Date
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const { params } = scope
  return (
    <search className="flex flex-wrap items-center justify-end gap-2">
      <AdsSearchInput
        label={t("ads.attributed.search")}
        maxLength={MAX_SEARCH_LENGTH}
        onCommit={scope.setSearch}
        value={params.q}
      />
      <AdsNetworkSelect network={params.network} onChange={scope.setNetwork} />
      <AdAccountFilter
        accounts={accounts}
        isApplicable={scope.isAccountApplicable}
        onChange={scope.setAdAccount}
        selected={scope.adAccountId}
      />
      <FilterSelect
        className="min-w-36 max-w-56 sm:min-w-44"
        label={t("ads.campaigns.filters.status")}
        onChange={scope.setStatus}
        options={ATTRIBUTED_STATUS_FILTERS.map((value) => {
          const label = t(ATTRIBUTED_STATUS_LABEL_KEYS[value])
          return {
            value,
            label:
              statusCounts &&
              (value === "on" || value === "off" || value === "deleted")
                ? t("ads.attributed.statusFilter.withCount", {
                    status: label,
                    count: statusCounts[value],
                  })
                : label,
          }
        })}
        size="default"
        value={params.status}
      />
      <AdsDateRangeFilter
        onChange={scope.setRange}
        range={scope.range}
        workspaceCreatedAt={workspaceCreatedAt}
        workspaceTimezone={workspaceTimezone}
      />
      <AdsMoreFilters
        channel={params.channel}
        filterCount={scope.filterCount}
        inboxIds={scope.inboxIds}
        inboxOptions={inboxOptions}
        onChannelChange={scope.setChannel}
        onClear={scope.clearMoreFilters}
        onInboxesChange={scope.setInboxes}
      >
        <Label className="min-h-8 cursor-pointer gap-2 font-normal">
          <Switch
            checked={params.onlyConversations}
            onCheckedChange={scope.setOnlyConversations}
          />
          {t("ads.attributed.onlyConversations")}
        </Label>
      </AdsMoreFilters>
    </search>
  )
}

/**
 * The Meta ad account picker. Shown while the list loads, when the workspace has a Meta account or
 * the URL names one. Choosing waits for a complete list and is off for another
 * network; clearing a selection is always possible. A saved id the list no
 * longer has shows as its id.
 */
function AdAccountFilter({
  accounts,
  isApplicable,
  onChange,
  selected,
}: {
  accounts: AdAccountsQuery
  isApplicable: boolean
  onChange: (adAccountId: string | null) => void
  selected: string | null
}) {
  const t = useTranslations()
  const listed = accounts.data?.data ?? []
  // While the list loads the picker stays (disabled) so the row does not shift.
  if (!accounts.isPending && listed.length === 0 && selected === null) {
    return null
  }
  const canChoose =
    isApplicable && !accounts.isError && accounts.data?.complete === true
  const listedItems = adAccountItems(listed)
  const items =
    selected !== null && !listedItems.some((item) => item.value === selected)
      ? [...listedItems, { value: selected, label: selected }]
      : listedItems
  return (
    <>
      <FilterSelect
        className="min-w-36 max-w-56 sm:min-w-44"
        disabled={!canChoose}
        label={t("ads.campaigns.filters.account")}
        onChange={(value) => onChange(value === ALL ? null : value)}
        options={[
          { value: ALL, label: t("ads.campaigns.filters.allAccounts") },
          ...items,
        ]}
        size="default"
        value={selected ?? ALL}
      />
      {selected !== null && (!canChoose || listed.length === 0) ? (
        <Button onClick={() => onChange(null)} type="button" variant="ghost">
          {t("ads.attributed.accountFilter.clear")}
        </Button>
      ) : null}
    </>
  )
}
