/**
 * Google Ads reporting adapter (stage 1 PR 4, `ads-stage-1-statistics-plan.md`
 * §4): campaigns, ad groups and ads of the workspace's one connected Google Ads
 * account, through the existing connection (scope `adwords`, no new
 * permission). Google calls our "ad set" an ad group: our level `adSet` is
 * Google's `adGroup` (`GOOGLE_LEVEL_OF`); the UI labels it "Nhóm quảng cáo".
 *
 * Every GAQL request is one operation of the platform project's daily quota
 * and is counted first (`google-reporting-access.ts`, R1 of
 * `ads-access-first-plan.md`): at the cap nothing is sent, the read is
 * `unavailable / appThrottled` and the last snapshot is served stale.
 * Conversion uploads never pass through here and are never stopped by it.
 *
 * `ads.getAttributedAds` reads every level through `readGoogleNetworkLevel`
 * (`ads-attribution/attributed-ads-network.ts`); a Google ad row's id is
 * `adGroupId~adId`, the fact `adKey` of `ads-attribution/fact-payload.ts`.
 * Notes the rows carry for the report (`GoogleRowNotes`): Performance Max
 * campaigns have no ad group or ad (chien-dich-4 / nhom-1), a shared budget's
 * campaign count (chien-dich-5), an unnamed ad's type and id (quang-cao-9),
 * reach only at campaign level within 92 days (cot-4). Budgets are the
 * campaign's on every row and "remaining" is not read (Google gives no
 * lifetime spend here). Status is the entity's own switch only (Google's
 * delivery status is not read). A level read costs 3–4 quota operations
 * (entities, numbers, purchases); the 60-minute snapshot keeps that to one
 * build per key. Release waits for Google Basic access (owner).
 */

import type { IntegrationGoogleAdsModel } from "@chatbotx.io/database/types"
import {
  GOOGLE_ADS_LEVEL_ROW_LIMIT,
  type GoogleAdsEntity,
  type GoogleAdsLevelMetrics,
  type GoogleAdsLevelPurchases,
  type GoogleAdsReportLevel,
  integration as integrationGoogleAds,
} from "@chatbotx.io/integration-google-ads"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { integrationGoogleAdsService } from "../integration-google-ads/service"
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
import {
  MAX_ADS_ANALYTICS_RANGE_DAYS,
  rangeDays,
  resolveTimezone,
} from "./date-range"
import {
  GOOGLE_LEVEL_OF,
  GOOGLE_REACH_MAX_DAYS,
  type GoogleRowNotes,
  googleBudgetOf,
  googleConversionMetricsOf,
  googleDisplayNameOf,
  googleNetworkMetricsOf,
  googleStatusOf,
  isPerformanceMax,
  sharedBudgetOf,
} from "./google-network-rows"
import {
  chargedGoogleRead,
  type GoogleReadOutcome,
  type GoogleReadToken,
  googleReadTokenOf,
  googleReportingIntegrationOf,
  workspaceTimezoneOf,
} from "./google-reporting-access"
import type {
  AdsCapabilities,
  AdsEntity,
  AdsNetworkRow,
  AdsReportingAdapter,
} from "./network-adapter"
import { type ServedReport, serveCoalescedReport } from "./report-serve"

type Failure = AdPerformanceReportFailure

/** Bump when the snapshot's shape or its GAQL fields change: old snapshots become unreachable. */
const FIELDS_VERSION = 1

const ALL_LEVELS = ["campaign", "adSet", "ad"] as const
const summed = { levels: ALL_LEVELS, aggregation: "sum" } as const
const ratio = { levels: ALL_LEVELS, aggregation: "ratio" } as const
const perRow = {
  levels: ALL_LEVELS,
  aggregation: "none",
  totals: "none",
} as const

/**
 * Google's columns per level (`ads-api-map.md` §1, fields/v25): reach
 * (`metrics.unique_users`) at campaign level only, conversations started
 * (`metrics.message_chats`) at campaign and ad group only, the budget is the
 * campaign's on every row, plus Google's own conversions, conversion value
 * and all conversions (plan §4 PR 4). No link clicks, frequency, leads,
 * comments, new conversations, budget remaining; delivery status and review
 * are not read. No row actions yet (PR 7).
 */
const GOOGLE_CAPABILITIES: AdsCapabilities = {
  columns: {
    spend: { ...summed, totals: "sameCurrency" },
    impressions: { ...summed, totals: "sameCurrency" },
    cpm: { ...ratio, totals: "sameCurrency" },
    reach: { levels: ["campaign"], aggregation: "none", totals: "none" },
    clicks: { ...summed, totals: "singleNetwork" },
    ctr: { ...ratio, totals: "singleNetwork" },
    cpc: { ...ratio, totals: "singleNetwork" },
    messagingConversationsStarted: {
      levels: ["campaign", "adSet"],
      aggregation: "sum",
      totals: "singleNetwork",
    },
    purchases: { ...summed, totals: "singleNetwork" },
    purchaseValue: { ...summed, totals: "singleNetwork" },
    purchaseRoas: { ...ratio, totals: "singleNetwork" },
    conversions: { ...summed, totals: "singleNetwork" },
    conversionsValue: { ...summed, totals: "singleNetwork" },
    allConversions: { ...summed, totals: "singleNetwork" },
    budget: perRow,
  },
  actions: {},
}

/** Why a row's reach is or is not there. */
export type GoogleReachState = "read" | "notAtLevel" | "rangeTooLong"

const reachStateOf = (
  level: AdsLevel,
  range: { from: string; to: string },
): GoogleReachState => {
  if (level !== "campaign") {
    return "notAtLevel"
  }
  return rangeDays(range.from, range.to) <= GOOGLE_REACH_MAX_DAYS
    ? "read"
    : "rangeTooLong"
}

// ── One counted request per GAQL query ──────────────────────────────────────

type GoogleCall = {
  workspaceId: string
  integration: IntegrationGoogleAdsModel
  token: GoogleReadToken
}

const contextOf = (call: GoogleCall) =>
  integrationGoogleAdsService.buildActionContext(
    call.workspaceId,
    call.integration,
  )

const TOO_MANY_ROWS: Failure = { state: "tooLarge", reason: "tooManyAds" }

/** A read of more rows than the bound is `tooLarge` (the query asks for one more to see it). */
const bounded = <T>(read: GoogleReadOutcome<T[]>): GoogleReadOutcome<T[]> =>
  "value" in read && read.value.length > GOOGLE_ADS_LEVEL_ROW_LIMIT
    ? { failure: TOO_MANY_ROWS }
    : read

async function readEntitiesOf(
  call: GoogleCall,
  level: GoogleAdsReportLevel,
): Promise<GoogleReadOutcome<GoogleAdsEntity[]>> {
  return bounded(
    await chargedGoogleRead({
      ...call,
      read: async () =>
        integrationGoogleAds.runAction("getLevelEntities", {
          ctx: await contextOf(call),
          props: {
            developerToken: call.token.developerToken,
            customerId: call.integration.customerId,
            level,
          },
        }),
    }),
  )
}

type MetricsPart = {
  currencyCode: string | null
  timeZone: string | null
  metrics: GoogleAdsLevelMetrics[]
  purchases: GoogleAdsLevelPurchases[]
}

/** The level's numbers, then its purchases: two counted requests, the second not sent when the first fails. */
async function readMetricsOf(
  call: GoogleCall,
  level: AdsLevel,
  range: { from: string; to: string },
): Promise<GoogleReadOutcome<MetricsPart>> {
  const googleLevel = GOOGLE_LEVEL_OF[level]
  const props = {
    developerToken: call.token.developerToken,
    customerId: call.integration.customerId,
    level: googleLevel,
    from: range.from,
    to: range.to,
  }
  const metrics = await chargedGoogleRead({
    ...call,
    read: async () =>
      integrationGoogleAds.runAction("getLevelMetrics", {
        ctx: await contextOf(call),
        props: { ...props, withReach: reachStateOf(level, range) === "read" },
      }),
  })
  if ("failure" in metrics) {
    return metrics
  }
  const rows = bounded({ value: metrics.value.rows })
  if ("failure" in rows) {
    return rows
  }
  const purchases = bounded(
    await chargedGoogleRead({
      ...call,
      read: async () =>
        integrationGoogleAds.runAction("getLevelPurchases", {
          ctx: await contextOf(call),
          props,
        }),
    }),
  )
  if ("failure" in purchases) {
    return purchases
  }
  return {
    value: {
      currencyCode: metrics.value.currencyCode,
      timeZone: metrics.value.timeZone,
      metrics: rows.value,
      purchases: purchases.value,
    },
  }
}

/** Meta's delivery issues, review notes and ad set schedule: Google's are not read. */
const NO_META_ENTITY_DATA: Pick<
  AdsEntity,
  "issues" | "reviewFeedback" | "schedule" | "effectiveStatus"
> = {
  issues: [],
  reviewFeedback: [],
  schedule: null,
  effectiveStatus: null,
}

// ── The level snapshot for the attribution report ───────────────────────────

/** The parents a level reads for its rows: the campaign has the budget and the channel type. */
const ENTITY_LEVELS_READ: Record<AdsLevel, readonly GoogleAdsReportLevel[]> = {
  campaign: ["campaign"],
  adSet: ["adGroup", "campaign"],
  ad: ["ad", "campaign"],
}

export type GoogleLevelSnapshot = SnapshotMeta & {
  level: AdsLevel
  reach: GoogleReachState
  adAccount: {
    id: string
    name: string | null
    currency: string
    timezone: string
  }
  entities: GoogleAdsEntity[]
  metrics: GoogleAdsLevelMetrics[]
  purchases: GoogleAdsLevelPurchases[]
}

type LevelRequest = {
  workspaceId: string
  from: string
  to: string
  level: AdsLevel
}

/** Entities first (one request per level read), then numbers and purchases; the first failure stops the rest. */
async function buildLevelSnapshot(
  request: LevelRequest,
  call: GoogleCall,
): Promise<BuildOutcome<GoogleLevelSnapshot, Failure>> {
  if (!(await isBuildAllowed(request.workspaceId))) {
    return failed(BUILD_RATE_LIMITED)
  }
  const entities: GoogleAdsEntity[] = []
  for (const level of ENTITY_LEVELS_READ[request.level]) {
    const read = await readEntitiesOf(call, level)
    if ("failure" in read) {
      return failed(read.failure)
    }
    entities.push(...read.value)
  }
  const part = await readMetricsOf(call, request.level, request)
  if ("failure" in part) {
    return failed(part.failure)
  }
  const { integration } = call
  const body = {
    entities,
    metrics: part.value.metrics,
    purchases: part.value.purchases,
  }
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
      freshForMs: SLOW_SOURCE_SNAPSHOT_FRESH_MS,
      level: request.level,
      reach: reachStateOf(request.level, request),
      adAccount: {
        id: integration.customerId,
        name: integration.descriptiveName,
        currency: part.value.currencyCode ?? integration.currencyCode ?? "",
        timezone: resolveTimezone(
          part.value.timeZone ??
            (await workspaceTimezoneOf(request.workspaceId)),
        ),
      },
      ...body,
    },
  }
}

/**
 * One coalesced snapshot per (workspace, account, level, range, fields
 * version), fresh 60 minutes like the campaign report. The developer token is
 * resolved only when a build runs.
 */
async function serveLevelSnapshot(
  request: LevelRequest,
): Promise<ServedReport<GoogleLevelSnapshot>> {
  if (rangeDays(request.from, request.to) > MAX_ADS_ANALYTICS_RANGE_DAYS) {
    return { failure: { state: "tooLarge", reason: "rangeTooLong" } }
  }
  const opened = await googleReportingIntegrationOf(request.workspaceId)
  if ("failure" in opened) {
    return opened
  }
  const { integration } = opened
  const keyHash = await sha256Hex(
    JSON.stringify([
      `google-level:${request.level}`,
      request.workspaceId,
      integration.customerId,
      request.from,
      request.to,
      FIELDS_VERSION,
    ]),
  )
  return await serveCoalescedReport<GoogleLevelSnapshot>({
    workspaceId: request.workspaceId,
    keyHash,
    build: async () => {
      const token = await googleReadTokenOf(request.workspaceId)
      if ("failure" in token) {
        return failed(token.failure)
      }
      return await buildLevelSnapshot(request, {
        workspaceId: request.workspaceId,
        integration,
        token: token.token,
      })
    },
  })
}

/** A Google row of a level: the shared row plus Google's own notes. */
export type GoogleNetworkRow = AdsNetworkRow & { google: GoogleRowNotes }

const byId = <T extends { id: string }>(rows: readonly T[]) =>
  new Map(rows.map((row) => [row.id, row]))

/**
 * The level's rows: every listed entity and every one with delivery in the
 * range (a removed one comes from the numbers alone). The budget of every row
 * is its campaign's.
 */
function googleRowsOf(snapshot: GoogleLevelSnapshot): GoogleNetworkRow[] {
  const googleLevel = GOOGLE_LEVEL_OF[snapshot.level]
  const own = byId(
    snapshot.entities.filter((entity) => entity.level === googleLevel),
  )
  const campaigns = byId(
    snapshot.entities.filter((entity) => entity.level === "campaign"),
  )
  const metrics = byId(snapshot.metrics)
  const purchases = byId(snapshot.purchases)
  const { currency } = snapshot.adAccount
  const ids = new Set([...own.keys(), ...metrics.keys()])
  return [...ids].flatMap((id): GoogleNetworkRow[] => {
    const entity = own.get(id)
    const delivery = metrics.get(id)
    const known = entity ?? delivery
    if (!known) {
      return []
    }
    const campaign = campaigns.get(known.campaignId)
    const display = googleDisplayNameOf(known)
    const status = entity?.status ?? null
    return [
      {
        network: "google",
        level: snapshot.level,
        id,
        name: display.name,
        campaignId: known.campaignId,
        campaignName: campaign?.name ?? known.campaignName,
        adSetId: known.adGroupId,
        adSetName: known.adGroupName,
        adAccountId: snapshot.adAccount.id,
        currency,
        configuredStatus: status,
        ...NO_META_ENTITY_DATA,
        status: googleStatusOf(status),
        budget: googleBudgetOf(
          known.campaignId,
          campaign?.budget ?? null,
          currency,
        ),
        hadDelivery: delivery !== undefined,
        metrics: googleNetworkMetricsOf(delivery, purchases.get(id)),
        google: {
          ...googleConversionMetricsOf(delivery),
          performanceMax: isPerformanceMax(
            campaign?.channelType ?? known.channelType,
          ),
          sharedBudget: sharedBudgetOf(campaign?.budget ?? null),
          adId: known.adId,
          adType: known.adType,
          nameFromType: display.nameFromType,
        },
      },
    ]
  })
}

export type GoogleNetworkLevel = {
  rows: GoogleNetworkRow[]
  adAccount: GoogleLevelSnapshot["adAccount"]
  /** "read": campaign reach is in `metrics.reach`; else every reach is null and shows "-". */
  reach: GoogleReachState
  /** Performance Max campaigns of the account: no ad group or ad rows exist for them. */
  performanceMaxCampaignIds: string[]
  dataAsOf: number
  /** Set when the last snapshot is served because a new read failed or the daily read budget is used up. */
  staleFailure?: UnavailableFailure
}

/**
 * Google's rows of one level for the attribution report: the connected
 * account's snapshot (see the header for what the caller wires). No inbox or
 * channel: the network's delivery is always the whole entity's.
 */
export async function readGoogleNetworkLevel(
  request: LevelRequest,
): Promise<{ failure: Failure } | GoogleNetworkLevel> {
  const served = await serveLevelSnapshot(request)
  if ("failure" in served) {
    return served
  }
  const { snapshot } = served
  return {
    rows: googleRowsOf(snapshot),
    adAccount: snapshot.adAccount,
    reach: snapshot.reach,
    performanceMaxCampaignIds: snapshot.entities
      .filter(
        (entity) =>
          entity.level === "campaign" && isPerformanceMax(entity.channelType),
      )
      .map((entity) => entity.id),
    dataAsOf: snapshot.builtAt,
    ...(served.staleFailure ? { staleFailure: served.staleFailure } : {}),
  }
}

export const googleReportingAdapter = {
  network: "google",
  capabilities: GOOGLE_CAPABILITIES,
  readLevel: readGoogleNetworkLevel,
} as const satisfies AdsReportingAdapter<typeof readGoogleNetworkLevel>
