"use client"

import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useQueryState } from "nuqs"
import { FilterSelect } from "@/components/filter-select"
import { orpc } from "@/lib/orpc/query"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"
import { adsNetworkParser } from "../schema/ads-overview-search-params"
import { AdsGoogleCampaignView } from "./ads-google-campaign-view"
import { AdsPerformanceView } from "./ads-performance-view"

/**
 * The Ads page: the per-ad table of Meta, or the campaign table of Google when
 * the workspace has a Google Ads connection that the tenant shows. The switch
 * is only offered then; a `network=google` link without one shows Meta. While
 * the connections load neither report starts.
 */
export function AdsNetworkPerformanceView(
  props: React.ComponentProps<typeof AdsPerformanceView> & {
    inboxOptions: readonly AdsInboxOption[]
  },
) {
  const t = useTranslations()
  const [network, setNetwork] = useQueryState("network", adsNetworkParser)
  const statuses = useQuery(
    orpc.adsAPI.listConnectionStatuses.queryOptions({
      input: { workspaceId: props.workspaceId },
    }),
  )
  if (statuses.isPending) {
    return (
      <Skeleton className="h-96 w-full" data-testid="ads-network-skeleton" />
    )
  }
  const googleShown =
    statuses.data?.items.some(
      (item) => item.kind === "googleAds" && item.status !== "notConnected",
    ) ?? false
  const networkSelect = googleShown ? (
    <FilterSelect
      className="w-36"
      label={t("ads.google.network.label")}
      onChange={(value) => setNetwork(value)}
      options={[
        { value: "meta", label: t("ads.google.network.meta") },
        { value: "google", label: t("ads.google.network.google") },
      ]}
      size="default"
      value={network}
    />
  ) : null
  if (googleShown && network === "google") {
    return (
      <AdsGoogleCampaignView
        canManage={props.canManage}
        networkSelect={networkSelect}
        workspaceCreatedAt={props.workspaceCreatedAt}
        workspaceId={props.workspaceId}
      />
    )
  }
  return <AdsPerformanceView {...props} networkSelect={networkSelect} />
}
