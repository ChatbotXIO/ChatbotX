"use client"

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  type InfiniteData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
} from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { orpc } from "@/lib/orpc/query"
import { useAdsLeadFilters } from "../../hooks/use-ads-lead-filters"
import { useAdsLeadMutations } from "../../hooks/use-ads-lead-mutations"
import { leadErrorCode, shouldRetryLeadRead } from "../../lib/lead-view"
import { AdsLeadSheet } from "./ads-lead-sheet"
import { AdsLeadsActions } from "./ads-leads-actions"
import { AdsLeadsFilters } from "./ads-leads-filters"
import { AdsLeadsList } from "./ads-leads-list"
import type { AdsLeadSummary } from "./types"

const PAGE_SIZE = 25
const TEST_LEAD_POLL_MS = 3000
const TEST_LEAD_WAIT_MS = 60_000
const SKELETON_KEYS = ["a", "b", "c", "d"] as const

type LeadsQuery = UseInfiniteQueryResult<
  InfiniteData<
    { items: AdsLeadSummary[]; nextCursor: string | null },
    string | undefined
  >,
  unknown
>

/** The list area: exactly one of skeleton, error, "nothing here" or the list. */
function LeadsBody({
  activeFilterCount,
  leads,
  mutations,
  onOpen,
  query,
}: {
  activeFilterCount: number
  leads: readonly AdsLeadSummary[]
  mutations: ReturnType<typeof useAdsLeadMutations>
  onOpen: (leadId: string) => void
  query: LeadsQuery
}) {
  const t = useTranslations()
  if (query.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        {SKELETON_KEYS.map((key) => (
          <Skeleton className="h-20" key={key} />
        ))}
      </div>
    )
  }
  if (query.isError) {
    const isBackfillPending =
      leadErrorCode(query.error) === "adsLeadsBackfillPending"
    return (
      <Alert role="alert">
        <AlertTitle>
          {isBackfillPending
            ? t("ads.leads.backfillPending.title")
            : t("ads.leads.loadError.title")}
        </AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          {isBackfillPending
            ? t("ads.leads.backfillPending.body")
            : t("ads.leads.loadError.body")}
          <Button
            onClick={() => query.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("ads.leads.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    )
  }
  if (leads.length === 0) {
    return (
      <p className="py-8 text-center text-muted-foreground text-sm">
        {activeFilterCount > 0
          ? t("ads.leads.list.noMatch")
          : t("ads.leads.list.empty")}
      </p>
    )
  }
  return (
    <AdsLeadsList
      hasNextPage={query.hasNextPage}
      isFetchingNextPage={query.isFetchingNextPage}
      leads={leads}
      mutations={mutations}
      onLoadMore={() => query.fetchNextPage()}
      onOpen={onOpen}
    />
  )
}

/** The leads tab: filters, the keyset list, the open lead and the header actions. Each state is its own panel; "nothing here" shows only after a read that succeeded and was empty. */
export function AdsLeadsView({
  canErase,
  workspaceId,
}: {
  canErase: boolean
  workspaceId: string
}) {
  const _t = useTranslations()
  const scope = useAdsLeadFilters()
  const mutations = useAdsLeadMutations(workspaceId)
  const { filters, params, setParams } = scope
  const [openedAt] = useState(() => Date.now())
  const query = useInfiniteQuery(
    orpc.adsAPI.listLeads.infiniteOptions({
      input: (cursor: string | undefined) => ({
        workspaceId,
        limit: PAGE_SIZE,
        cursor,
        ...filters,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      retry: shouldRetryLeadRead,
      // A test lead that was just sent arrives through the webhook a few seconds later.
      refetchInterval: (current) =>
        params.test &&
        current.state.data?.pages.every((page) => page.items.length === 0) &&
        Date.now() - openedAt < TEST_LEAD_WAIT_MS
          ? TEST_LEAD_POLL_MS
          : false,
    }),
  )
  const leads = query.data?.pages.flatMap((page) => page.items) ?? []
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <AdsLeadsFilters filters={scope} />
        <AdsLeadsActions filters={filters} workspaceId={workspaceId} />
      </div>

      <LeadsBody
        activeFilterCount={scope.activeCount}
        leads={leads}
        mutations={mutations}
        onOpen={(leadId) => setParams({ lead: leadId })}
        query={query}
      />

      <AdsLeadSheet
        canErase={canErase}
        leadId={params.lead}
        mutations={mutations}
        onClose={() => setParams({ lead: null })}
        workspaceId={workspaceId}
      />
    </div>
  )
}
