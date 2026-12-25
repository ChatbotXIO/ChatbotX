"use client"

import { MAX_SEARCH_LENGTH } from "@chatbotx.io/business/ads-analytics/ad-performance-report-schema"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useDebouncedCallback } from "@chatbotx.io/ui/hooks/use-debounced-callback"
import { SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import type { AdsAttributedScope } from "../hooks/use-ads-attributed-scope"
import type { AdsFactReportInboxOption } from "../hooks/use-ads-fact-report-range"
import {
  AdsDateRangeFilter,
  AdsMoreFilters,
  AdsNetworkSelect,
} from "./ads-report-filter-parts"

const SEARCH_DEBOUNCE_MS = 300

/** The search box: typed text commits after a pause; a URL change from elsewhere (back, a link) replaces it. */
function AdsAttributedSearch({ scope }: { scope: AdsAttributedScope }) {
  const t = useTranslations()
  const { q } = scope.params
  const [search, setSearch] = useState(q ?? "")
  const lastCommitted = useRef(q)
  const commit = useDebouncedCallback((value: string) => {
    const next = value.trim() || null
    lastCommitted.current = next
    scope.setSearch(next)
  }, SEARCH_DEBOUNCE_MS)

  useEffect(() => {
    if (q !== lastCommitted.current) {
      commit.cancel()
      lastCommitted.current = q
      setSearch(q ?? "")
    }
  }, [q, commit])

  return (
    <div className="relative min-w-0 flex-1 basis-48">
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        aria-label={t("ads.attributed.search")}
        className="h-9 pl-9"
        maxLength={MAX_SEARCH_LENGTH}
        onChange={(event) => {
          setSearch(event.target.value)
          commit(event.target.value)
        }}
        placeholder={t("ads.attributed.search")}
        type="search"
        value={search}
      />
    </div>
  )
}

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
      <AdsAttributedSearch scope={scope} />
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
