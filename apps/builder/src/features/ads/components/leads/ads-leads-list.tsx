"use client"

import { adsLeadStatuses } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useFormatter, useTranslations } from "next-intl"
import { useMemo } from "react"
import { FilterSelect } from "@/components/filter-select"
import type { useAdsLeadMutations } from "../../hooks/use-ads-lead-mutations"
import {
  isLeadChangeable,
  LEAD_NETWORK_KEY,
  LEAD_STATE_KEY,
  LEAD_STATUS_KEY,
} from "../../lib/lead-view"
import type { AdsLeadSummary } from "./types"

/** Network and state of a lead in words; a lead that is ready needs no state. */
export function useLeadLabels() {
  const t = useTranslations()
  return {
    status: (status: AdsLeadSummary["status"]) => t(LEAD_STATUS_KEY[status]),
    network: (network: string) =>
      network in LEAD_NETWORK_KEY
        ? t(LEAD_NETWORK_KEY[network as keyof typeof LEAD_NETWORK_KEY])
        : network,
    state: (state: AdsLeadSummary["state"]) =>
      state in LEAD_STATE_KEY
        ? t(LEAD_STATE_KEY[state as keyof typeof LEAD_STATE_KEY])
        : null,
  }
}

function LeadRow({
  lead,
  mutations,
  onOpen,
}: {
  lead: AdsLeadSummary
  mutations: ReturnType<typeof useAdsLeadMutations>
  onOpen: () => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  const labels = useLeadLabels()
  const statusOptions = useMemo(
    () =>
      adsLeadStatuses.map((status) => ({
        value: status,
        label: t(LEAD_STATUS_KEY[status]),
      })),
    [t],
  )
  const changeable = isLeadChangeable(lead)
  const state = lead.state === "ready" ? null : labels.state(lead.state)
  const when = lead.submittedAt ?? lead.receivedAt
  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
      <button
        className="flex min-h-11 min-w-0 flex-1 flex-col gap-1 rounded-md text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onOpen}
        type="button"
      >
        <span className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 break-words font-medium">
            {lead.formName ??
              (lead.source === "conversation"
                ? t("ads.leads.row.conversationLead")
                : t("ads.leads.row.formLead"))}
          </span>
          <Badge variant="outline">{labels.network(lead.network)}</Badge>
          {lead.isTest ? (
            <Badge variant="secondary">{t("ads.leads.row.test")}</Badge>
          ) : null}
          {lead.recovered ? (
            <Badge variant="secondary">{t("ads.leads.row.recovered")}</Badge>
          ) : null}
          {state ? <Badge variant="secondary">{state}</Badge> : null}
          {lead.erased ? (
            <Badge variant="destructive">{t("ads.leads.row.erased")}</Badge>
          ) : null}
        </span>
        <span className="min-w-0 break-words text-muted-foreground text-sm">
          {[lead.adName, lead.campaignName].filter(Boolean).join(" · ") ||
            t("ads.leads.row.noAd")}
        </span>
        <span className="text-muted-foreground text-xs">
          {when
            ? format.dateTime(new Date(when), {
                dateStyle: "medium",
                timeStyle: "short",
              })
            : t("ads.leads.row.timePending")}
          {lead.value && lead.currency
            ? ` · ${format.number(Number(lead.value), { style: "currency", currency: lead.currency })}`
            : ""}
        </span>
      </button>
      <FilterSelect
        className="min-h-11 w-full sm:w-40"
        disabled={!changeable || mutations.isChanging}
        label={t("ads.leads.row.statusAria")}
        onChange={(status) =>
          mutations.changeStatus({
            leadId: lead.id,
            status,
            version: lead.version,
          })
        }
        options={statusOptions}
        size="default"
        value={lead.status}
      />
    </li>
  )
}

/** The loaded leads, newest first, with "Load more" when the keyset has another page. */
export function AdsLeadsList({
  hasNextPage,
  isFetchingNextPage,
  leads,
  mutations,
  onLoadMore,
  onOpen,
}: {
  hasNextPage: boolean
  isFetchingNextPage: boolean
  leads: readonly AdsLeadSummary[]
  mutations: ReturnType<typeof useAdsLeadMutations>
  onLoadMore: () => void
  onOpen: (leadId: string) => void
}) {
  const t = useTranslations()
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {leads.map((lead) => (
          <LeadRow
            key={lead.id}
            lead={lead}
            mutations={mutations}
            onOpen={() => onOpen(lead.id)}
          />
        ))}
      </ul>
      {hasNextPage ? (
        <Button
          className="self-center"
          disabled={isFetchingNextPage}
          onClick={onLoadMore}
          type="button"
          variant="outline"
        >
          {isFetchingNextPage
            ? t("ads.leads.list.loadingMore")
            : t("ads.leads.list.loadMore")}
        </Button>
      ) : null}
    </div>
  )
}
