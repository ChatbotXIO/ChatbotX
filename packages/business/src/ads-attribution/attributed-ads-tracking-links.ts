import {
  type AdsTrackingLinkNetwork,
  adsTrackingLinkAdKey,
  adsTrackingLinkNetworks,
  type ContactActivityAdProvider,
} from "@chatbotx.io/database/partials"
import type {
  AdsLevel,
  NetworkMetrics,
} from "../ads-analytics/ad-performance-report-schema"
import type {
  AdsCapabilities,
  AdsNetworkRow,
} from "../ads-analytics/network-adapter"
import { minorToMajorNumber } from "../ads-tracking-link/cost-split"
import { adsTrackingLinkService } from "../ads-tracking-link/service"
import type { AttributedAdsNetworkCoverage } from "./attributed-ads-schema"
import type { WholeLocalDays } from "./time-buckets"

/** A network whose only numbers are tracking-link cost entries. */
export const isTrackingLinkNetwork = (
  network: ContactActivityAdProvider | null,
): network is AdsTrackingLinkNetwork =>
  adsTrackingLinkNetworks.safeParse(network).success

/**
 * What a tracking-link network fills: the typed-in spend of each link, at the
 * ad level (a link is an ad; it has no ad set and no campaign id), added up
 * per currency. Impressions, clicks and the rest are never known.
 */
export const TRACKING_LINK_CAPABILITIES: AdsCapabilities = {
  columns: {
    spend: { levels: ["ad"], aggregation: "sum", totals: "sameCurrency" },
  },
  actions: {},
}

/** A link's row carries only its spend; every other number is unknown (0 here, never shown: not in the capabilities). */
const spendOnly = (spend: number): NetworkMetrics => ({
  spend,
  impressions: 0,
  reach: null,
  frequency: null,
  clicks: 0,
  ctr: null,
  cpc: null,
  cpm: null,
  linkClicks: null,
  linkCtr: null,
  linkCpc: null,
  messagingConversationsStarted: null,
  newMessagingConversations: null,
  leads: null,
  purchases: null,
  purchaseValue: null,
  purchaseRoas: null,
  comments: null,
})

export type TrackingLinkData = {
  /** One row per link at the ad level; `hadDelivery` is whether cost was entered for the range. */
  rows: AdsNetworkRow[]
  coverage: AttributedAdsNetworkCoverage[]
}

/**
 * The tracking links of the wanted networks as ad rows, with the cost
 * entered for the report's days (split per day, the remainder on an entry's
 * last day). A network with no link has no coverage entry: nothing of it is
 * listed. Cost is per link, never narrowed by channel or inbox: a link opens
 * one inbox.
 */
export async function readTrackingLinkData(input: {
  workspaceId: string
  days: WholeLocalDays
  level: AdsLevel
  timezone: string
  wants: (network: ContactActivityAdProvider) => boolean
}): Promise<TrackingLinkData> {
  const networks = adsTrackingLinkNetworks.options.filter(input.wants)
  const links = await adsTrackingLinkService.listReportLinks({
    workspaceId: input.workspaceId,
    networks,
    firstDay: input.days.firstDay,
    lastDay: input.days.lastDay,
  })
  const dataAsOf = new Date().toISOString()
  const present = new Set(links.map(({ link }) => link.network))
  const isAd = input.level === "ad"
  return {
    rows: isAd
      ? links.map(({ link, cost }) => ({
          level: "ad",
          id: adsTrackingLinkAdKey(link.id),
          name: link.name,
          campaignId: null,
          campaignName: link.campaignName,
          adSetId: null,
          adSetName: null,
          configuredStatus: null,
          effectiveStatus: null,
          issues: [],
          reviewFeedback: [],
          schedule: null,
          network: link.network,
          adAccountId: "",
          currency: cost?.currency ?? "",
          status: "unknown",
          budget: null,
          hadDelivery: cost !== null,
          metrics: spendOnly(
            cost ? minorToMajorNumber(cost.amountMinor, cost.currency) : 0,
          ),
        }))
      : [],
    coverage: networks
      .filter((network) => present.has(network))
      .map((network) => ({
        network,
        state: "connected",
        dataLevel: isAd ? "ad" : null,
        metricBasis: isAd ? "native" : null,
        timezone: input.timezone,
        dataAsOf,
        isStale: false,
      })),
  }
}
