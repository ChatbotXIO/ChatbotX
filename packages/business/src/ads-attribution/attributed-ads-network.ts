import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import type { Snapshot } from "../ads-analytics/ad-performance-report-rows"
import type {
  AdPerformanceReportFailure,
  AdsLevel,
  NetworkMetrics,
} from "../ads-analytics/ad-performance-report-schema"
import type { GoogleNetworkRow } from "../ads-analytics/google-network-adapter"
import {
  type LevelSnapshot,
  type MetaNetworkGroup,
  networkMetricsOfRow,
} from "../ads-analytics/meta-network-adapter"
import {
  ADS_REPORTING_ADAPTERS,
  type AdsNetworkRow,
  adsAdapterOf,
} from "../ads-analytics/network-adapter"
import type { ServedReport } from "../ads-analytics/report-serve"
import type { ReportingSources } from "../ads-analytics/reporting-sources"
import {
  LIVE_ANSWER_PROVENANCE,
  mergeProvenance,
} from "../ads-analytics/stored-insights/provenance"
import type {
  TiktokAdRef,
  TiktokNetworkRow,
} from "../ads-analytics/tiktok-network-rows"
import { ConversionsRequestError } from "../conversions/errors"
import { logger } from "../logger"
import type {
  AttributedAdsNetworkCapabilities,
  AttributedAdsNetworkCoverage,
} from "./attributed-ads-schema"
import {
  isTrackingLinkNetwork,
  readTrackingLinkData,
  TRACKING_LINK_CAPABILITIES,
} from "./attributed-ads-tracking-links"
import type { WholeLocalDays } from "./time-buckets"

/** A Meta ad of the ad snapshots: where Meta lists it now, and its whole delivery in its account's currency. */
export type MetaAd = {
  adId: string
  adAccountId: string
  campaignId: string | null
  campaignName: string | null
  adSetId: string | null
  adSetName: string | null
  /** The Facebook Page that runs the ad; null when Meta did not return it. */
  pageId: string | null
  /** The ad's creative (Meta `creative.id` and `creative.name`); null when Meta did not return them. */
  creativeId: string | null
  creativeName: string | null
  /** The ad's status and whether it delivered in the range: what `isListedRow` judges. */
  status: AdsNetworkRow["status"]
  hadDelivery: boolean
  currency: string
  metrics: NetworkMetrics
}

/** The networks' own rows for the report. */
export type NetworkData = {
  /** Every Meta ad of the read accounts (the parents of an ad, and the ads a narrowed parent sums). */
  metaAds: MetaAd[]
  /** Meta's rows of the report's level, with Meta's own numbers at that level. */
  metaRows: AdsNetworkRow[]
  /** The reporting sources the Meta read resolved; absent when Meta was not read or the read failed. */
  metaSources?: ReportingSources
  /** Google's rows of the report's level (ad set = ad group), with Google's own numbers at that level. */
  googleRows: GoogleNetworkRow[]
  /** Google's ads, read only for a campaign or ad group report narrowed by a channel or inboxes: the rows sum the matching ones. */
  googleAds: GoogleNetworkRow[]
  /** TikTok's rows of the report's level (ad set = ad group; ad = `ad_id_v2`), with TikTok's own numbers at that level. */
  tiktokRows: TiktokNetworkRow[]
  /** TikTok's ads, read only for a campaign or ad group report narrowed by a channel or inboxes: the rows sum the matching ones. */
  tiktokAds: TiktokNetworkRow[]
  /** Every TikTok ad by the id the seller sees, with the ids a click on it can carry (an Upgraded Smart+ creative's) and its parents. */
  tiktokAdRefs: TiktokAdRef[]
  /** Tracking links (Zalo, LINE, Telegram) as ad rows, with the cost entered for the range. */
  trackingLinkRows: AdsNetworkRow[]
  coverage: AttributedAdsNetworkCoverage[]
}

type Coverage = AttributedAdsNetworkCoverage
type Reason = NonNullable<Coverage["reason"]>

const NO_DATA = {
  dataLevel: null,
  metricBasis: null,
  timezone: null,
  dataAsOf: null,
  isStale: false,
} as const

const UNAVAILABLE: AdPerformanceReportFailure = {
  state: "unavailable",
  reason: "providerUnavailable",
}

const reasonOf = (
  failure: Exclude<AdPerformanceReportFailure, { state: "notConnected" }>,
): Reason => {
  switch (failure.state) {
    case "reconnectRequired":
    case "adAccountNotFound":
      return failure.state
    case "tooLarge":
      // A range over the network's limit cannot happen here (it is checked first).
      return failure.reason === "rangeTooLong" ? "tooMuchData" : failure.reason
    case "unavailable":
      return failure.reason
    default:
      return failure satisfies never
  }
}

/** A network that answered with a failure: our numbers stay, the network's are left out with the reason. */
const failedCoverage = (
  network: ContactActivityAdProvider,
  failure: AdPerformanceReportFailure,
): Coverage => {
  if (failure.state === "notConnected") {
    return { network, state: "notConnected", ...NO_DATA }
  }
  return {
    network,
    state: "unavailable",
    reason: reasonOf(failure),
    ...(failure.state === "unavailable" &&
    failure.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: failure.retryAfterSeconds }
      : {}),
    ...NO_DATA,
  }
}

/**
 * What an error of a network read means for that network: a range it no
 * longer keeps is `rangeTooOld`, anything else (logged) is `unavailable`.
 */
function coverageOfError(
  network: ContactActivityAdProvider,
  workspaceId: string,
  err: unknown,
): Coverage {
  if (err instanceof ConversionsRequestError && err.key === "rangeTooOld") {
    return { network, state: "unavailable", reason: "rangeTooOld", ...NO_DATA }
  }
  logger.error(
    { err, workspaceId, network },
    "Ads network data for the attributed ads report failed",
  )
  return failedCoverage(network, UNAVAILABLE)
}

/**
 * Any error of a network read is that network's `unavailable`, never the
 * report's: our own numbers do not depend on it.
 */
async function readSafely<T>(
  network: ContactActivityAdProvider,
  workspaceId: string,
  read: () => Promise<{ value: T; coverage: Coverage }>,
  none: T,
): Promise<{ value: T; coverage: Coverage }> {
  try {
    return await read()
  } catch (err) {
    return {
      value: none,
      coverage: coverageOfError(network, workspaceId, err),
    }
  }
}

type ServedPart<S> = Extract<ServedReport<S>, { snapshot: unknown }>

/** The served parts of a group whose rows were built, else the group's failure. */
const partsOf = (
  group: MetaNetworkGroup,
):
  | { parts: [ServedPart<Snapshot>, ServedPart<LevelSnapshot>] }
  | { failure: AdPerformanceReportFailure } => {
  if ("failure" in group.ads) {
    return { failure: group.ads.failure }
  }
  if ("failure" in group.level) {
    return { failure: group.level.failure }
  }
  return group.rows === null
    ? { failure: UNAVAILABLE }
    : { parts: [group.ads, group.level] }
}

type PartSnapshot = {
  builtAt: number
  adAccounts?: { id: string; included: boolean; reason?: Reason }[]
  accountsComplete?: false
}

/**
 * Why a connection that could not list its ad accounts may hide some: an
 * expired or invalid one needs a reconnect, a failed list is temporary.
 * Undefined when every connection listed its accounts.
 */
function sourcesReasonOf(sources: ReportingSources): Reason | undefined {
  const health = new Set(sources.sources.map((source) => source.health))
  if (health.has("reconnectRequired")) {
    return "reconnectRequired"
  }
  if (health.has("temporarilyUnavailable") || !sources.accountsComplete) {
    return "providerUnavailable"
  }
  return
}

/**
 * Meta's coverage over every currency group: `connected` when every account
 * of every group is in (in both of its snapshots) and every connection listed
 * its accounts, `partial` (with the known missing accounts, 0 when only a
 * connection's list is missing) otherwise, the first group's failure when
 * none could be read.
 */
function metaCoverageOf(
  groups: MetaNetworkGroup[],
  sources: ReportingSources,
  basis: Pick<Coverage, "dataLevel" | "metricBasis">,
  /** The rows hold the ads' numbers (ad level, or campaigns and ad sets summed from ads), not the network's own level numbers. */
  isFromAds: boolean,
): Coverage {
  const reads = groups.map((group) => ({ group, read: partsOf(group) }))
  const served = reads.flatMap(({ read }) => ("parts" in read ? [read] : []))
  const failed = reads.flatMap(({ group, read }) =>
    "failure" in read
      ? [
          {
            coverage: failedCoverage("meta", read.failure),
            accounts: group.accountCount,
          },
        ]
      : [],
  )
  const [first] = served
  if (!first) {
    return failed[0]?.coverage ?? failedCoverage("meta", UNAVAILABLE)
  }
  const parts = served.flatMap((read) => read.parts)
  const snapshots: PartSnapshot[] = parts.map((part) => part.snapshot)
  // An account left out of either snapshot of its group is missing once.
  const excluded = new Map<string, Reason | undefined>()
  for (const snapshot of snapshots) {
    for (const account of snapshot.adAccounts ?? []) {
      if (!(account.included || excluded.has(account.id))) {
        excluded.set(account.id, account.reason)
      }
    }
  }
  const excludedAccountCount =
    failed.reduce((sum, group) => sum + group.accounts, 0) + excluded.size
  const sourcesReason = sourcesReasonOf(sources)
  const isPartial =
    excludedAccountCount > 0 ||
    sourcesReason !== undefined ||
    snapshots.some((snapshot) => snapshot.accountsComplete === false)
  const staleRetries = parts.flatMap(
    (part) => part.staleFailure?.retryAfterSeconds ?? [],
  )
  const reason: Reason =
    failed.map((group) => group.coverage.reason).find(Boolean) ??
    [...excluded.values()].find(Boolean) ??
    sourcesReason ??
    "providerUnavailable"
  return {
    network: "meta",
    ...(isPartial
      ? { state: "partial", reason, excludedAccountCount }
      : { state: "connected" }),
    ...basis,
    timezone: first.parts[0].snapshot.timezone,
    dataAsOf: new Date(
      Math.min(...snapshots.map((snapshot) => snapshot.builtAt)),
    ).toISOString(),
    isStale: parts.some((part) => part.staleFailure !== undefined),
    insights: isFromAds
      ? mergeProvenance(served.map((read) => read.parts[0].snapshot.insights))
      : LIVE_ANSWER_PROVENANCE,
    ...(staleRetries.length > 0
      ? { retryAfterSeconds: Math.max(...staleRetries) }
      : {}),
  }
}

/**
 * Meta's ads and the rows of `level`, through the adapter's ad and level
 * snapshots (their gates, caches and build budget), one currency group after
 * the other. A group that cannot be read leaves only its accounts out. A
 * campaign or ad set report narrowed by a channel or inboxes sums its ads
 * (`metricBasis: summedAds`); otherwise the rows are Meta's own numbers.
 */
async function readMeta(
  workspaceId: string,
  days: WholeLocalDays,
  level: AdsLevel,
  isNarrowed: boolean,
  adAccountId: string | undefined,
): Promise<{
  value: Pick<NetworkData, "metaAds" | "metaRows" | "metaSources">
  coverage: Coverage
}> {
  const read = await ADS_REPORTING_ADAPTERS.meta.readLevel({
    workspaceId,
    from: days.firstDay,
    to: days.lastDay,
    level,
    withLevelInsights: !isNarrowed,
    ...(adAccountId === undefined ? {} : { adAccountId }),
  })
  if ("failure" in read) {
    return {
      value: { metaAds: [], metaRows: [] },
      coverage: failedCoverage("meta", read.failure),
    }
  }
  const metaAds: MetaAd[] = []
  const metaRows: AdsNetworkRow[] = []
  for (const group of read.groups) {
    const served = partsOf(group)
    if (!("parts" in served) || group.rows === null) {
      continue
    }
    const [ads] = served.parts
    for (const row of ads.snapshot.rows) {
      metaAds.push({
        adId: row.adId,
        adAccountId: row.adAccountId,
        campaignId: row.campaignId,
        campaignName: row.campaignName,
        adSetId: row.adSetId,
        adSetName: row.adSetName,
        pageId: row.pageId,
        creativeId: row.creativeId,
        creativeName: row.creativeName,
        status: row.status,
        hadDelivery: row.hadDelivery,
        currency: ads.snapshot.currency,
        metrics: networkMetricsOfRow(row),
      })
    }
    metaRows.push(...group.rows)
  }
  const isSummed = isNarrowed && level !== "ad"
  return {
    value: { metaAds, metaRows, metaSources: read.sources },
    coverage: metaCoverageOf(
      read.groups,
      read.sources,
      {
        dataLevel: isSummed ? "ad" : level,
        metricBasis: isSummed ? "summedAds" : "native",
      },
      level === "ad" || isSummed,
    ),
  }
}

/**
 * Google's rows of `level` from the connected account's level snapshot.
 * Narrowed (`isNarrowed`), a campaign or ad group row is the sum of its ads
 * that have our numbers in that scope, like Meta's (a whole campaign's spend
 * is never shown as filtered spend; reach "-"): Google's ads are read too, and
 * the report fails for Google when either read does. An ad row keeps the
 * whole ad's numbers.
 */
async function readGoogle(
  workspaceId: string,
  days: WholeLocalDays,
  level: AdsLevel,
  isNarrowed: boolean,
): Promise<{
  value: Pick<NetworkData, "googleRows" | "googleAds">
  coverage: Coverage
}> {
  const isSummed = isNarrowed && level !== "ad"
  const readLevel = (at: AdsLevel) =>
    ADS_REPORTING_ADAPTERS.google.readLevel({
      workspaceId,
      from: days.firstDay,
      to: days.lastDay,
      level: at,
    })
  const [read, ads] = await Promise.all([
    readLevel(level),
    isSummed ? readLevel("ad") : null,
  ])
  const failed = (failure: AdPerformanceReportFailure) => ({
    value: { googleRows: [], googleAds: [] },
    coverage: failedCoverage("google", failure),
  })
  if ("failure" in read) {
    return failed(read.failure)
  }
  if (ads && "failure" in ads) {
    return failed(ads.failure)
  }
  const staleRetries = [read, ...(ads ? [ads] : [])].flatMap(
    (part) => part.staleFailure?.retryAfterSeconds ?? [],
  )
  return {
    value: { googleRows: read.rows, googleAds: ads?.rows ?? [] },
    coverage: {
      network: "google",
      state: "connected",
      dataLevel: isSummed ? "ad" : level,
      metricBasis: isSummed ? "summedAds" : "native",
      timezone: read.adAccount.timezone,
      dataAsOf: new Date(
        Math.min(read.dataAsOf, ads?.dataAsOf ?? read.dataAsOf),
      ).toISOString(),
      isStale:
        read.staleFailure !== undefined || ads?.staleFailure !== undefined,
      ...(staleRetries.length > 0
        ? { retryAfterSeconds: Math.max(...staleRetries) }
        : {}),
      performanceMaxCampaignIds: read.performanceMaxCampaignIds,
      ...(read.reach === "rangeTooLong" ? { reachNotRead: read.reach } : {}),
    },
  }
}

type TiktokValue = Pick<
  NetworkData,
  "tiktokRows" | "tiktokAds" | "tiktokAdRefs"
>

const NO_TIKTOK: TiktokValue = {
  tiktokRows: [],
  tiktokAds: [],
  tiktokAdRefs: [],
}

/**
 * TikTok's rows of `level` from the connection's level snapshot (every
 * advertiser it authorized). Narrowed (`isNarrowed`), a campaign or ad group
 * row is the sum of its ads that have our numbers in that scope, like Meta's
 * and Google's: TikTok's ads are read too. An advertiser that could not be
 * read leaves only its rows out (`partial`). GMV Max campaigns are never in
 * TikTok's reports (`gmvMaxNotIncluded`); a range over 365 days is read in
 * two parts and has no reach (`reachNotRead: readInParts`).
 */
async function readTiktok(
  workspaceId: string,
  days: WholeLocalDays,
  level: AdsLevel,
  isNarrowed: boolean,
): Promise<{ value: TiktokValue; coverage: Coverage }> {
  const isSummed = isNarrowed && level !== "ad"
  const readLevel = (at: AdsLevel) =>
    ADS_REPORTING_ADAPTERS.tiktok.readLevel({
      workspaceId,
      from: days.firstDay,
      to: days.lastDay,
      level: at,
    })
  const [read, ads] = await Promise.all([
    readLevel(level),
    isSummed ? readLevel("ad") : null,
  ])
  const failed = (failure: AdPerformanceReportFailure) => ({
    value: NO_TIKTOK,
    coverage: failedCoverage("tiktok", failure),
  })
  if ("failure" in read) {
    return failed(read.failure)
  }
  if (ads && "failure" in ads) {
    return failed(ads.failure)
  }
  const parts = [read, ...(ads ? [ads] : [])]
  const staleRetries = parts.flatMap(
    (part) => part.staleFailure?.retryAfterSeconds ?? [],
  )
  const failedAdvertisers = new Map(
    parts.flatMap((part) =>
      part.failedAdvertisers.map((entry) => [
        entry.advertiserId,
        entry.failure,
      ]),
    ),
  )
  const [firstFailure] = failedAdvertisers.values()
  return {
    value: {
      tiktokRows: read.rows,
      tiktokAds: ads?.rows ?? [],
      tiktokAdRefs: read.adRefs,
    },
    coverage: {
      network: "tiktok",
      ...(firstFailure
        ? {
            state: "partial",
            reason:
              failedCoverage("tiktok", firstFailure).reason ??
              "providerUnavailable",
            excludedAccountCount: failedAdvertisers.size,
          }
        : { state: "connected" }),
      dataLevel: isSummed ? "ad" : level,
      metricBasis: isSummed ? "summedAds" : "native",
      timezone: read.timezone,
      dataAsOf: new Date(
        Math.min(...parts.map((part) => part.dataAsOf)),
      ).toISOString(),
      isStale: parts.some((part) => part.staleFailure !== undefined),
      ...(staleRetries.length > 0
        ? { retryAfterSeconds: Math.max(...staleRetries) }
        : {}),
      gmvMaxNotIncluded: true,
      ...(read.readInParts ? { reachNotRead: "readInParts" as const } : {}),
    },
  }
}

const ALL_LEVELS: AdsLevel[] = ["campaign", "adSet", "ad"]

/** What each network supports in this report, from its adapter (typed-in spend for a tracking-link network), and which of its operations this API performs. */
export function networkCapabilitiesOf(
  network: ContactActivityAdProvider,
): AttributedAdsNetworkCapabilities {
  const adapter = adsAdapterOf(network)
  const capabilities = isTrackingLinkNetwork(network)
    ? TRACKING_LINK_CAPABILITIES
    : adapter?.capabilities
  return {
    network,
    levels: ALL_LEVELS,
    columns: capabilities?.columns ?? {},
    actions: capabilities?.actions ?? {},
    operations: [
      ...(adapter?.updateEntityStatus ? ["updateEntityStatus" as const] : []),
      ...(adapter?.readRecommendations
        ? ["getEntityRecommendations" as const]
        : []),
    ],
  }
}

/**
 * The networks' rows of `level` for the report's whole days (read in each ad
 * account's own timezone), through the existing snapshots, gates and caches.
 * Runs outside any database transaction; only `network` is read when it is
 * set. `isNarrowed` (a channel or inboxes) makes every network's parent rows
 * sums of its matching ads (Meta, Google and TikTok).
 */
export async function readNetworkData(input: {
  workspaceId: string
  days: WholeLocalDays
  network: ContactActivityAdProvider | undefined
  level: AdsLevel
  isNarrowed: boolean
  /** The workspace timezone: the days of tracking-link cost entries. */
  timezone: string
  /** Meta only: read just this ad account (the others are never read). */
  adAccountId?: string
}): Promise<NetworkData> {
  const { workspaceId, days, level, isNarrowed } = input
  const wants = (network: ContactActivityAdProvider): boolean =>
    input.network === undefined || input.network === network
  const [meta, google, tiktok, trackingLinks] = await Promise.all([
    wants("meta")
      ? readSafely(
          "meta",
          workspaceId,
          () =>
            readMeta(workspaceId, days, level, isNarrowed, input.adAccountId),
          { metaAds: [], metaRows: [] },
        )
      : null,
    wants("google")
      ? readSafely(
          "google",
          workspaceId,
          () => readGoogle(workspaceId, days, level, isNarrowed),
          { googleRows: [], googleAds: [] },
        )
      : null,
    wants("tiktok")
      ? readSafely(
          "tiktok",
          workspaceId,
          () => readTiktok(workspaceId, days, level, isNarrowed),
          NO_TIKTOK,
        )
      : null,
    readTrackingLinkData({
      workspaceId,
      days,
      level,
      timezone: input.timezone,
      wants,
    }),
  ])
  return {
    metaAds: meta?.value.metaAds ?? [],
    metaRows: meta?.value.metaRows ?? [],
    metaSources: meta?.value.metaSources,
    googleRows: google?.value.googleRows ?? [],
    googleAds: google?.value.googleAds ?? [],
    ...(tiktok?.value ?? NO_TIKTOK),
    trackingLinkRows: trackingLinks.rows,
    coverage: [
      ...(meta ? [meta.coverage] : []),
      ...(google ? [google.coverage] : []),
      ...(tiktok ? [tiktok.coverage] : []),
      ...trackingLinks.coverage,
    ],
  }
}
