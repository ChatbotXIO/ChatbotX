"use client"

import {
  campaignTreeStatusChoices,
  MAX_CAMPAIGN_TREE_SEARCH_LENGTH,
} from "@chatbotx.io/business/ads-campaign-tree/schema"
import { advertisingNetworks } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import type { z } from "zod"
import { FilterSelect } from "@/components/filter-select"
import type { AdsCampaignsScope } from "../hooks/use-ads-campaigns-scope"
import { NETWORK_LABELS } from "../lib/ads-time-report"
import { AdsSearchInput } from "./ads-search-input"

const ALL = "all"

/** The status labels of the choices: the network-neutral statuses, then "no longer listed" and "deleted". */
const STATUS_CHOICE_KEYS = {
  active: "ads.performance.status.active",
  paused: "ads.performance.status.paused",
  inReview: "ads.performance.status.inReview",
  rejected: "ads.performance.status.rejected",
  withIssues: "ads.performance.status.withIssues",
  archived: "ads.performance.status.archived",
  unlisted: "ads.campaigns.status.unlisted",
  deleted: "ads.performance.status.deleted",
} as const satisfies Record<z.infer<typeof campaignTreeStatusChoices>, string>

type Account = {
  adAccountId: string
  name: string | null
  network: (typeof advertisingNetworks.options)[number]
}

/** The Campaigns tab's filters in one row: search, network, ad account and status; the level is chosen by the tabs above the table. */
export function AdsCampaignsFilters({
  accounts,
  scope,
}: {
  /** The accounts the list can show; null until the first read. */
  accounts: readonly Account[] | null
  scope: AdsCampaignsScope
}) {
  const t = useTranslations()
  const { params } = scope
  // Only networks the workspace has an account on (a hidden network has none in the list).
  const networkChoices = advertisingNetworks.options.filter(
    (network) =>
      network === params.network ||
      (accounts ?? []).some((account) => account.network === network),
  )
  const accountChoices = (accounts ?? []).filter(
    (account) => params.network === null || account.network === params.network,
  )
  return (
    <search className="flex flex-wrap items-center justify-end gap-2">
      <AdsSearchInput
        label={t("ads.campaigns.search")}
        maxLength={MAX_CAMPAIGN_TREE_SEARCH_LENGTH}
        onCommit={scope.setSearch}
        value={params.q}
      />
      <FilterSelect
        className="min-w-36 max-w-56 sm:min-w-40"
        label={t("ads.time.filters.network")}
        onChange={(value) =>
          scope.setNetwork(
            advertisingNetworks.options.find((n) => n === value) ?? null,
          )
        }
        options={[
          { value: ALL, label: t("ads.time.filters.allNetworks") },
          ...networkChoices.map((value) => ({
            value,
            label: NETWORK_LABELS[value],
          })),
        ]}
        size="default"
        value={params.network ?? ALL}
      />
      <FilterSelect
        className="min-w-36 max-w-56 sm:min-w-44"
        disabled={accounts === null}
        label={t("ads.campaigns.filters.account")}
        onChange={(value) => scope.setAdAccountId(value === ALL ? null : value)}
        options={[
          { value: ALL, label: t("ads.campaigns.filters.allAccounts") },
          ...accountChoices.map((account) => ({
            value: account.adAccountId,
            label: account.name ?? account.adAccountId,
          })),
        ]}
        placeholder={params.adAccountId ?? undefined}
        size="default"
        value={params.adAccountId ?? ALL}
      />
      <FilterSelect
        className="min-w-36 max-w-56 sm:min-w-44"
        label={t("ads.campaigns.filters.status")}
        onChange={(value) =>
          scope.setStatus(
            campaignTreeStatusChoices.options.find(
              (status) => status === value,
            ) ?? null,
          )
        }
        options={[
          { value: ALL, label: t("ads.performance.statusFilter.all") },
          ...campaignTreeStatusChoices.options.map((value) => ({
            value,
            label: t(STATUS_CHOICE_KEYS[value]),
          })),
        ]}
        size="default"
        value={params.status ?? ALL}
      />
      {scope.hasFilters ? (
        <Button onClick={scope.clearFilters} type="button" variant="ghost">
          {t("ads.performance.clearFilters")}
        </Button>
      ) : null}
    </search>
  )
}
