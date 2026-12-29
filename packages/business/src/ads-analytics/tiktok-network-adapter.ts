/**
 * TikTok Ads reporting adapter (stage 1 PR 5, `ads-stage-1-statistics-plan.md`
 * §4): campaigns, ad groups and ads of every advertiser the workspace's TikTok
 * Ads connection authorized, through the TikTok Marketing API v1.3 (the
 * connection's long-term token in `Access-Token`). TikTok calls our "ad set"
 * an ad group (`TIKTOK_LEVEL_OF`).
 *
 * Built from TikTok's official docs only; nothing here was checked on a real
 * account (docs only, not checked on a real account). Docs read 2026-12-24:
 * - Run a synchronous report:
 *   https://business-api.tiktok.com/portal/docs/run-a-synchronous-report/v1.3
 * - Reporting FAQ (20,000-ad truncation, date limits, deleted ads):
 *   https://business-api.tiktok.com/portal/docs/reporting-faqs/v1.3
 * - Get campaigns / ad groups / ads, Get ad account details, Upgraded Smart+
 *   FAQ, Rate limits, Return codes (cited where used).
 *
 * Per advertiser and level read: `/advertiser/info/` (currency and timezone:
 * report dates are the advertiser's days, amounts its currency), the lists
 * (`/campaign/get/`, `/adgroup/get/`, `/ad/get/`), the names and switches of Upgraded
 * Smart+ ads (`/smart_plus/ad/get/`), then `/report/integrated/get/` of
 * the level, every page, for each window of at most 365 days (a 366-day range
 * is two reads: their numbers are added and reach is "-").
 *
 * Rules (quang-cao-8, an-toan-5):
 * - Deleted objects are in the report: the level's status filter is
 *   `STATUS_ALL`.
 * - One ad row per `ad_id_v2`: the ad level is read by `ad_id` (the only ad
 *   dimension messaging metrics are documented with), then the creatives of
 *   an Upgraded Smart+ ad are added up into their ad (`smart_plus_ad_id` of
 *   `/ad/get/`); reach of an ad made of several creatives is "-". `adRefs`
 *   names every clicked id of an ad, so our facts keyed by a clicked creative
 *   land on that ad's row.
 * - Over 20,000 ads TikTok cuts the report and says so in `X-Tt-Ads-Throttle`:
 *   the cut read is thrown away and read again filtered by campaign ids, 100
 *   at a time, halving a part that is still cut; a single campaign still cut
 *   fails the advertiser with `tooManyAds`. A cut total is never shown.
 * - GMV Max campaigns are not in these reports (`/gmv_max/report/get/`):
 *   the coverage says so (`gmvMaxNotIncluded`).
 * - Currencies are never mixed: every row carries its advertiser's currency.
 * - Every request is counted first (`tiktok-reporting-access.ts`); a throttle
 *   answer parks the endpoint and the last snapshot is served stale.
 * Row actions: the own switch (`updateEntityStatus`) and the ad group advice
 * (`readRecommendations`), `tiktok-status.ts` / `tiktok-recommendations.ts`.
 */

import {
  getAdvertiserInfo,
  listAdGroupsPage,
  listAdsPage,
  listCampaignsPage,
  listSmartPlusAdsByIds,
  readReportPage,
  TIKTOK_FILTER_MAX_IDS,
  TIKTOK_REPORT_MAX_DAYS,
  type TiktokReportLevel,
  type TiktokReportRow,
} from "@chatbotx.io/integration-tiktok-ads"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { reconcileTiktokAccepted } from "../ads-entity-management/tiktok-accepted"
import {
  readTiktokEntityLive,
  updateTiktokEntity,
} from "../ads-entity-management/tiktok-entity-change"
import { duplicateTiktokEntity } from "../ads-entity-management/tiktok-entity-structure"
import { readTiktokRecommendations } from "../ads-entity-management/tiktok-recommendations"
import { pendingTiktokBudgetOf } from "../ads-entity-management/tiktok-scheduled-budget"
import {
  readTiktokEntityStatuses,
  writeTiktokEntityStatus,
} from "../ads-entity-management/tiktok-status"
import { PARTIAL_FRESH_MS } from "./ad-performance-report-accounts"
import {
  BUILD_RATE_LIMITED,
  isBuildAllowed,
  type UnavailableFailure,
} from "./ad-performance-report-reads"
import { MAX_SNAPSHOT_BYTES, textEncoder } from "./ad-performance-report-rows"
import type {
  AdPerformanceReportFailure,
  AdsLevel,
} from "./ad-performance-report-schema"
import {
  type BuildOutcome,
  failed,
  SLOW_SOURCE_SNAPSHOT_FRESH_MS,
  type SnapshotMeta,
} from "./ad-performance-snapshot-store"
import { MAX_ADS_ANALYTICS_RANGE_DAYS, rangeDays } from "./date-range"
import { mutationGenerationsOf } from "./mutation-generation"
import type { AdsCapabilities, AdsReportingAdapter } from "./network-adapter"
import { type ServedReport, serveCoalescedReport } from "./report-serve"
import {
  adRefsOf,
  canonicalAdIdOf,
  reportWindowsOf,
  sumReportRows,
  TIKTOK_LEVEL_OF,
  type TiktokAdRef,
  type TiktokAdvertiserRead,
  type TiktokNetworkRow,
  tiktokRowsOf,
} from "./tiktok-network-rows"
import {
  chargedTiktokRead,
  MAX_PAGES,
  readAllTiktokPages,
  type TiktokCall,
  type TiktokReadOutcome,
  type TiktokReportingAccess,
  TOO_MANY_ADS,
  tiktokReportingAccessOf,
} from "./tiktok-reporting-access"

type Failure = AdPerformanceReportFailure

/** Bump when the snapshot's shape or the fields read change: old snapshots become unreachable. */
const FIELDS_VERSION = 2

const ALL_LEVELS = ["campaign", "adSet", "ad"] as const
const summed = { levels: ALL_LEVELS, aggregation: "sum" } as const
const ratio = { levels: ALL_LEVELS, aggregation: "ratio" } as const

/**
 * TikTok's columns (`ads-api-map.md` §1, Supported metrics v1.3): every
 * number at every level; reach never combined; clicks are destination clicks;
 * purchases, value and ROAS are website purchases; the two conversation
 * numbers stay apart. No link clicks, frequency, leads, new messaging
 * contacts, Google conversions, budget remaining, delivery status or review.
 * Row actions: the own switch only.
 */
const TIKTOK_CAPABILITIES: AdsCapabilities = {
  columns: {
    spend: { ...summed, totals: "sameCurrency" },
    impressions: { ...summed, totals: "sameCurrency" },
    cpm: { ...ratio, totals: "sameCurrency" },
    reach: { levels: ALL_LEVELS, aggregation: "none", totals: "none" },
    clicks: { ...summed, totals: "singleNetwork" },
    ctr: { ...ratio, totals: "singleNetwork" },
    cpc: { ...ratio, totals: "singleNetwork" },
    purchases: { ...summed, totals: "singleNetwork" },
    purchaseValue: { ...summed, totals: "singleNetwork" },
    purchaseRoas: { ...ratio, totals: "singleNetwork" },
    comments: { ...summed, totals: "singleNetwork" },
    tiktokDirectMessageConversations: { ...summed, totals: "singleNetwork" },
    tiktokMessagingAppConversations: { ...summed, totals: "singleNetwork" },
    budget: { levels: ALL_LEVELS, aggregation: "none", totals: "none" },
  },
  // Row actions (docs only, not checked on a real account): the own switch of
  // every level, the budget of a campaign or an ad group, the copy of a
  // campaign. No rename, schedule or delete handler; a TikTok ad group's other
  // fields are never sent (its ordinary update is a full replacement).
  actions: {
    status: ALL_LEVELS,
    budget: ["campaign", "adSet"],
    copy: ["campaign"],
  },
}

type ReportRead = { rows: TiktokReportRow[] } | { truncated: true }

/** Every page of one report request; any cut page makes the whole read cut. */
async function readReport(
  call: TiktokCall,
  request: {
    level: TiktokReportLevel
    startDate: string
    endDate: string
    campaignIds?: readonly string[]
  },
): Promise<TiktokReadOutcome<ReportRead>> {
  const rows: TiktokReportRow[] = []
  for (let page = 1; ; page += 1) {
    if (page > MAX_PAGES) {
      return { failure: TOO_MANY_ADS }
    }
    const read = await chargedTiktokRead({
      ...call,
      endpoint: "report/integrated/get",
      read: (token) =>
        readReportPage(token, {
          ...request,
          advertiserId: call.advertiserId,
          page,
        }),
    })
    if ("failure" in read) {
      return read
    }
    if (read.value.truncated) {
      return { value: { truncated: true } }
    }
    rows.push(...read.value.rows)
    if (page >= read.value.totalPage) {
      return { value: { rows } }
    }
  }
}

const chunk = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

/**
 * Reads campaigns in parts until no part is cut: 100 ids a request (the
 * filter's limit), halving a part TikTok still cuts. One campaign still cut
 * cannot be read whole: `tooManyAds`.
 */
async function readCampaignParts(
  call: TiktokCall,
  request: { level: TiktokReportLevel; startDate: string; endDate: string },
  campaignIds: readonly string[],
): Promise<TiktokReadOutcome<TiktokReportRow[]>> {
  const rows: TiktokReportRow[] = []
  const queue = chunk(campaignIds, TIKTOK_FILTER_MAX_IDS)
  for (let part = queue.shift(); part; part = queue.shift()) {
    const read = await readReport(call, { ...request, campaignIds: part })
    if ("failure" in read) {
      return read
    }
    if ("rows" in read.value) {
      rows.push(...read.value.rows)
      continue
    }
    if (part.length === 1) {
      return { failure: TOO_MANY_ADS }
    }
    const half = Math.ceil(part.length / 2)
    queue.unshift(part.slice(0, half), part.slice(half))
  }
  return { value: rows }
}

/**
 * The level's report rows over the whole range, one row per id: one read per
 * window, a cut read read again by campaign. Rows of several windows are
 * added up (their reach is dropped).
 */
async function readLevelReport(
  call: TiktokCall,
  level: AdsLevel,
  range: { from: string; to: string },
  knownCampaignIds: readonly string[],
): Promise<TiktokReadOutcome<TiktokReportRow[]>> {
  const tiktokLevel = TIKTOK_LEVEL_OF[level]
  const rows: TiktokReportRow[] = []
  for (const window of reportWindowsOf(
    range.from,
    range.to,
    TIKTOK_REPORT_MAX_DAYS,
  )) {
    const request = { level: tiktokLevel, ...window }
    const read = await readReport(call, request)
    if ("failure" in read) {
      return read
    }
    if ("rows" in read.value) {
      rows.push(...read.value.rows)
      continue
    }
    const parts = await readCampaignParts(call, request, knownCampaignIds)
    if ("failure" in parts) {
      return parts
    }
    rows.push(...parts.value)
  }
  return { value: sumReportRows(rows, (row) => row.id) }
}

/** The name and own switch of Upgraded Smart+ ads themselves, 100 ids a request. */
async function readSmartPlusAds(
  call: TiktokCall,
  smartPlusAdIds: readonly string[],
): Promise<TiktokReadOutcome<TiktokAdvertiserRead["smartPlusAds"]>> {
  const found: TiktokAdvertiserRead["smartPlusAds"] = {}
  for (const part of chunk(smartPlusAdIds, TIKTOK_FILTER_MAX_IDS)) {
    const read = await chargedTiktokRead({
      ...call,
      endpoint: "smart_plus/ad/get",
      read: (token) => listSmartPlusAdsByIds(token, call.advertiserId, part),
    })
    if ("failure" in read) {
      return read
    }
    for (const entry of read.value) {
      found[entry.smartPlusAdId] = {
        name: entry.name,
        operationStatus: entry.operationStatus,
        secondaryStatus: entry.secondaryStatus,
      }
    }
  }
  return { value: found }
}

/** One advertiser's lists and level report; the first failure stops it. */
async function readAdvertiser(
  call: TiktokCall,
  info: { name: string | null; currency: string; timezone: string | null },
  level: AdsLevel,
  range: { from: string; to: string },
): Promise<TiktokReadOutcome<TiktokAdvertiserRead>> {
  const { advertiserId } = call
  const campaigns = await readAllTiktokPages(
    call,
    "campaign/get",
    (token, page) => listCampaignsPage(token, advertiserId, page),
  )
  if ("failure" in campaigns) {
    return campaigns
  }
  const adGroups = await readAllTiktokPages(
    call,
    "adgroup/get",
    (token, page) => listAdGroupsPage(token, advertiserId, page),
  )
  if ("failure" in adGroups) {
    return adGroups
  }
  const ads = await readAllTiktokPages(call, "ad/get", (token, page) =>
    listAdsPage(token, advertiserId, page),
  )
  if ("failure" in ads) {
    return ads
  }
  const upgradedAdIds = [
    ...new Set(ads.value.flatMap((ad) => ad.smartPlusAdId ?? [])),
  ]
  const smartPlusAds =
    level === "ad" ? await readSmartPlusAds(call, upgradedAdIds) : { value: {} }
  if ("failure" in smartPlusAds) {
    return smartPlusAds
  }
  const knownCampaignIds = [
    ...new Set([
      ...campaigns.value.map((campaign) => campaign.id),
      ...adGroups.value.flatMap((adGroup) => adGroup.campaignId ?? []),
      ...ads.value.flatMap((ad) => ad.campaignId ?? []),
    ]),
  ]
  const report = await readLevelReport(call, level, range, knownCampaignIds)
  if ("failure" in report) {
    return report
  }
  // Ad level is summed twice: above per report window, here creatives -> their canonical ad.
  const adIdOf = new Map(ads.value.map((ad) => [ad.adId, canonicalAdIdOf(ad)]))
  return {
    value: {
      advertiserId,
      ...info,
      campaigns: campaigns.value,
      adGroups: adGroups.value,
      ads: ads.value,
      smartPlusAds: smartPlusAds.value,
      report:
        level === "ad"
          ? sumReportRows(report.value, (row) => adIdOf.get(row.id) ?? row.id)
          : sumReportRows(report.value, (row) => row.id),
    },
  }
}

export type TiktokLevelSnapshot = SnapshotMeta & {
  level: AdsLevel
  /** The range was read in several windows: reach is "-" everywhere. */
  readInParts: boolean
  advertisers: TiktokAdvertiserRead[]
  /** Advertisers that could not be read: their rows are missing (`partial`). */
  failedAdvertisers: { advertiserId: string; failure: Failure }[]
  accountsComplete?: false
}

type LevelRequest = {
  workspaceId: string
  from: string
  to: string
  level: AdsLevel
}

type AdvertiserOutcome =
  | { read: TiktokAdvertiserRead }
  | { advertiserId: string; failure: Failure }

/** Every advertiser of the connection: currency and timezone first, then each one's level read. */
async function readAdvertisers(
  request: LevelRequest,
  access: TiktokReportingAccess,
): Promise<TiktokReadOutcome<AdvertiserOutcome[]>> {
  const advertiserIds = access.integration.advertisers.map(
    (advertiser) => advertiser.advertiserId,
  )
  const [first] = advertiserIds
  if (first === undefined) {
    return { value: [] }
  }
  const infos = await chargedTiktokRead({
    access,
    advertiserId: first,
    endpoint: "advertiser/info",
    read: (token) => getAdvertiserInfo(token, advertiserIds),
  })
  if ("failure" in infos) {
    return infos
  }
  const outcomes: AdvertiserOutcome[] = []
  for (const advertiserId of advertiserIds) {
    const info = infos.value.find(
      (entry) => entry.advertiserId === advertiserId,
    )
    if (!info?.currency) {
      // Without its currency no amount can be shown: never another currency's.
      outcomes.push({ advertiserId, failure: { state: "adAccountNotFound" } })
      continue
    }
    const read = await readAdvertiser(
      { access, advertiserId },
      { name: info.name, currency: info.currency, timezone: info.timezone },
      request.level,
      request,
    )
    outcomes.push(
      "failure" in read ? { advertiserId, ...read } : { read: read.value },
    )
  }
  return { value: outcomes }
}

/**
 * Builds a level snapshot. An advertiser that fails leaves only its rows out
 * (`partial`), unless an older complete snapshot exists and the failure is
 * temporary: then the build fails and that one is served stale.
 */
async function buildLevelSnapshot(
  request: LevelRequest,
  access: TiktokReportingAccess,
  hasStale: boolean,
): Promise<BuildOutcome<TiktokLevelSnapshot, Failure>> {
  if (!(await isBuildAllowed(request.workspaceId))) {
    return failed(BUILD_RATE_LIMITED)
  }
  const outcomes = await readAdvertisers(request, access)
  if ("failure" in outcomes) {
    return failed(outcomes.failure)
  }
  const advertisers = outcomes.value.flatMap((outcome) =>
    "read" in outcome ? [outcome.read] : [],
  )
  const failedAdvertisers = outcomes.value.flatMap((outcome) =>
    "failure" in outcome
      ? [{ advertiserId: outcome.advertiserId, failure: outcome.failure }]
      : [],
  )
  const [firstFailure] = failedAdvertisers
  // Any temporary failure (not only the first) falls back to a complete stale snapshot.
  const temporaryFailure = failedAdvertisers.find(
    (entry) => entry.failure.state === "unavailable",
  )
  if (
    firstFailure &&
    (advertisers.length === 0 || (hasStale && temporaryFailure))
  ) {
    return failed((temporaryFailure ?? firstFailure).failure)
  }
  const body = { advertisers, failedAdvertisers }
  const bytes = textEncoder.encode(JSON.stringify(body)).length
  if (bytes > MAX_SNAPSHOT_BYTES) {
    return failed({ state: "tooLarge", reason: "tooMuchData" })
  }
  return {
    kind: "snapshot",
    snapshot: {
      id: crypto.randomUUID(),
      builtAt: Date.now(),
      bytes,
      // A partial snapshot (an advertiser left out) is fresh only briefly, so
      // the next request tries the missing advertiser again.
      freshForMs:
        failedAdvertisers.length > 0
          ? PARTIAL_FRESH_MS
          : SLOW_SOURCE_SNAPSHOT_FRESH_MS,
      level: request.level,
      readInParts:
        reportWindowsOf(request.from, request.to, TIKTOK_REPORT_MAX_DAYS)
          .length > 1,
      ...body,
      ...(failedAdvertisers.length > 0
        ? { accountsComplete: false as const }
        : {}),
    },
  }
}

/**
 * One coalesced snapshot per (workspace, connection grant, level, range,
 * fields version), fresh 60 minutes like Google's. A reconnect changes the
 * grant (`updatedAt`), so its reads never serve the old grant's numbers.
 */
async function serveLevelSnapshot(
  request: LevelRequest,
): Promise<ServedReport<TiktokLevelSnapshot>> {
  if (rangeDays(request.from, request.to) > MAX_ADS_ANALYTICS_RANGE_DAYS) {
    return { failure: { state: "tooLarge", reason: "rangeTooLong" } }
  }
  const opened = await tiktokReportingAccessOf(request.workspaceId)
  if ("failure" in opened) {
    return opened
  }
  const { access } = opened
  const keyHash = await sha256Hex(
    JSON.stringify([
      `tiktok-level:${request.level}`,
      request.workspaceId,
      access.integration.id,
      access.integration.updatedAt.toISOString(),
      // The chosen advertisers: another selection is another report.
      access.integration.advertisers.map((entry) => entry.advertiserId),
      request.from,
      request.to,
      FIELDS_VERSION,
      // Our own status writes move it, so a refresh never serves the old switch.
      await mutationGenerationsOf(
        "tiktok",
        access.integration.advertisers.map((entry) => entry.advertiserId),
      ),
    ]),
  )
  return await serveCoalescedReport<TiktokLevelSnapshot>({
    workspaceId: request.workspaceId,
    keyHash,
    build: (hasStale) => buildLevelSnapshot(request, access, hasStale),
  })
}

export type TiktokNetworkLevel = {
  rows: TiktokNetworkRow[]
  /** Every ad of the read advertisers by the id the seller sees, with the ids a click can carry. */
  adRefs: TiktokAdRef[]
  /** The first advertiser's timezone (report days are each advertiser's own). */
  timezone: string | null
  readInParts: boolean
  /** How many advertisers could not be read now. */
  failedAdvertisers: { advertiserId: string; failure: Failure }[]
  dataAsOf: number
  /** Set when the last snapshot is served because a new read failed. */
  staleFailure?: UnavailableFailure
}

/**
 * TikTok's rows of one level for the attribution report (see the header for
 * what the caller wires). No inbox or channel: the network's delivery is
 * always the whole entity's.
 */
export async function readTiktokNetworkLevel(
  request: LevelRequest,
): Promise<{ failure: Failure } | TiktokNetworkLevel> {
  const served = await serveLevelSnapshot(request)
  if ("failure" in served) {
    return served
  }
  const { snapshot } = served
  const dropReach = (row: TiktokNetworkRow): TiktokNetworkRow =>
    snapshot.readInParts
      ? { ...row, metrics: { ...row.metrics, reach: null } }
      : row
  return {
    rows: snapshot.advertisers.flatMap((read) =>
      tiktokRowsOf(snapshot.level, read).map(dropReach),
    ),
    adRefs: snapshot.advertisers.flatMap(adRefsOf),
    timezone: snapshot.advertisers[0]?.timezone ?? null,
    readInParts: snapshot.readInParts,
    failedAdvertisers: snapshot.failedAdvertisers,
    dataAsOf: snapshot.builtAt,
    ...(served.staleFailure ? { staleFailure: served.staleFailure } : {}),
  }
}

export const tiktokReportingAdapter = {
  network: "tiktok",
  capabilities: TIKTOK_CAPABILITIES,
  readLevel: readTiktokNetworkLevel,
  updateEntityStatus: writeTiktokEntityStatus,
  readEntityStatuses: readTiktokEntityStatuses,
  updateEntity: updateTiktokEntity,
  readEntityLive: readTiktokEntityLive,
  duplicateEntity: duplicateTiktokEntity,
  reconcileAccepted: reconcileTiktokAccepted,
  pendingBudgetOf: pendingTiktokBudgetOf,
  readRecommendations: readTiktokRecommendations,
} as const satisfies AdsReportingAdapter<typeof readTiktokNetworkLevel>
