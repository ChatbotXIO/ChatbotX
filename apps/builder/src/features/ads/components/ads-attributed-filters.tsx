"use client"

import { MAX_SEARCH_LENGTH } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useTranslations } from "next-intl"
import type { AdsAttributedScope } from "../hooks/use-ads-attributed-scope"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import {
  AdsDateRangeFilter,
  AdsMoreFilters,
  AdsNetworkSelect,
} from "./ads-report-filter-parts"
import { AdsSearchInput } from "./ads-search-input"

/** The Ads page's filters in one row: search, network, dates and "Filters (n)" (channel, inboxes of any channel, only with conversations). */
export function AdsAttributedFilters({
  inboxOptions,
  scope,
  workspaceCreatedAt,
  workspaceTimezone,
}: {
  inboxOptions: readonly AdsFactReportInboxOption[]
  scope: AdsAttributedScope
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
