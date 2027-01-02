"use client"

import { MAX_SEARCH_LENGTH } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import type { ReportingAdAccounts } from "@chatbotx.io/business/ads-analytics/reporting-schema"
import {
  CREATIVE_SORT_KEYS,
  CREATIVE_STATUS_FILTERS,
  type ReadyAdsCreatives,
} from "@chatbotx.io/business/ads-creatives/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import type { UseQueryResult } from "@tanstack/react-query"
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { FilterSelect } from "@/components/filter-select"
import type { AdsCreativesScope } from "../hooks/use-ads-creatives-scope"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import { adAccountItems } from "../lib/ad-account-items"
import { ATTRIBUTED_STATUS_LABEL_KEYS } from "../lib/ads-attributed-report"
import { CREATIVE_SORT_LABEL_KEYS } from "../lib/ads-creatives"
import { AdsDateRangeFilter, AdsMoreFilters } from "./ads-report-filter-parts"
import { AdsSearchInput } from "./ads-search-input"

type AdAccountsQuery = Pick<
  UseQueryResult<ReportingAdAccounts>,
  "data" | "isError" | "isPending"
>

/**
 * The Creatives page's filters in one row: search, the ad account (required:
 * there is no "all accounts"), status, dates, "Filters (n)" (channel, inboxes)
 * and the sort (its key, its direction and, for revenue, its currency).
 */
export function AdsCreativesFilters({
  accounts,
  currencies,
  hasCreatives,
  inboxOptions,
  revenueCurrency,
  scope,
  statusCounts,
  workspaceCreatedAt,
  workspaceTimezone,
}: {
  accounts: AdAccountsQuery
  /** The currencies of the filtered creatives' revenue; null until a report is there, empty when none has revenue. */
  currencies: readonly string[] | null
  /** The answer lists at least one creative: the no-revenue hint is only about those. */
  hasCreatives: boolean
  inboxOptions: readonly AdsFactReportInboxOption[]
  /** The currency a revenue sort compares in (one of `currencies`), null with none. */
  revenueCurrency: string | null
  scope: AdsCreativesScope
  /** The ready report's counts; null until one is there: the choices then show no count. */
  statusCounts: ReadyAdsCreatives["statusCounts"] | null
  workspaceCreatedAt: Date
  workspaceTimezone: string
}) {
  const t = useTranslations()
  const { params } = scope
  return (
    <search className="flex flex-wrap items-center justify-end gap-2">
      <AdsSearchInput
        label={t("ads.creatives.search")}
        maxLength={MAX_SEARCH_LENGTH}
        onCommit={scope.setSearch}
        value={params.q}
      />
      <AdAccountSelect
        accounts={accounts}
        onChange={scope.setAdAccount}
        selected={scope.adAccountId}
      />
      <FilterSelect
        className="min-w-36 max-w-56 sm:min-w-44"
        label={t("ads.campaigns.filters.status")}
        onChange={scope.setStatus}
        options={CREATIVE_STATUS_FILTERS.map((value) => {
          const label = t(ATTRIBUTED_STATUS_LABEL_KEYS[value])
          return {
            value,
            label:
              statusCounts && (value === "on" || value === "off")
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
      />
      <SortControls
        currencies={currencies}
        hasCreatives={hasCreatives}
        revenueCurrency={revenueCurrency}
        scope={scope}
      />
    </search>
  )
}

/** The ad account picker: the workspace's reporting accounts, never "all". A URL id the list lacks shows as its id (the report then says it is not found). */
function AdAccountSelect({
  accounts,
  onChange,
  selected,
}: {
  accounts: AdAccountsQuery
  onChange: (adAccountId: string) => void
  selected: string | null
}) {
  const t = useTranslations()
  const items = adAccountItems(accounts.data?.data ?? [])
  const options =
    selected !== null && !items.some((item) => item.value === selected)
      ? [...items, { value: selected, label: selected }]
      : items
  return (
    <FilterSelect
      className="min-w-36 max-w-56 sm:min-w-44"
      disabled={accounts.isError || accounts.isPending || options.length === 0}
      label={t("ads.campaigns.filters.account")}
      onChange={onChange}
      options={options}
      placeholder={t("ads.creatives.filters.accountPlaceholder")}
      size="default"
      value={selected ?? ""}
    />
  )
}

/**
 * What the cards are ranked by, best first by default. Revenue compares in one
 * currency of the filtered creatives' totals: with none the choice is off, with
 * the reason beside it.
 */
function SortControls({
  currencies,
  hasCreatives,
  revenueCurrency,
  scope,
}: {
  currencies: readonly string[] | null
  hasCreatives: boolean
  revenueCurrency: string | null
  scope: AdsCreativesScope
}) {
  const t = useTranslations()
  const { params } = scope
  const known = currencies ?? []
  const isDescending = scope.direction === "desc"
  const directionLabel = t(
    isDescending
      ? "ads.creatives.sort.descending"
      : "ads.creatives.sort.ascending",
  )
  return (
    <>
      <FilterSelect
        className="min-w-40 max-w-56"
        label={t("ads.creatives.sort.label")}
        onChange={(key) =>
          scope.sortBy(
            key,
            key === "revenue" ? (revenueCurrency ?? undefined) : undefined,
          )
        }
        options={CREATIVE_SORT_KEYS.map((key) => ({
          value: key,
          label: t(CREATIVE_SORT_LABEL_KEYS[key]),
          disabled: key === "revenue" && known.length === 0,
        }))}
        size="default"
        value={params.sort}
      />
      <Button
        aria-label={directionLabel}
        className="h-9"
        onClick={scope.toggleDirection}
        title={directionLabel}
        type="button"
        variant="outline"
      >
        {isDescending ? (
          <ArrowDownIcon aria-hidden="true" />
        ) : (
          <ArrowUpIcon aria-hidden="true" />
        )}
      </Button>
      {params.sort === "revenue" && known.length > 0 ? (
        <FilterSelect
          className="w-28"
          label={t("ads.attributed.sortCurrency")}
          onChange={scope.setSortCurrency}
          options={known.map((currency) => ({
            value: currency,
            label: currency,
          }))}
          size="default"
          value={revenueCurrency ?? ""}
        />
      ) : null}
      {hasCreatives && currencies !== null && currencies.length === 0 ? (
        <span className="text-muted-foreground text-xs" role="note">
          {t("ads.creatives.sort.noRevenue")}
        </span>
      ) : null}
    </>
  )
}
