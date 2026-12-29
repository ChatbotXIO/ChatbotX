import {
  type GoogleAdsEntity,
  type GoogleAdsLevelMetrics,
  type GoogleAdsLevelPurchases,
  type GoogleAdsReportLevel,
  integration as integrationGoogleAds,
} from "@chatbotx.io/integration-google-ads"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { readGoogleRecommendations } from "../ads-entity-management/google-recommendations"
import {
  readGoogleEntityStatuses,
  updateGoogleEntityStatus,
} from "../ads-entity-management/google-status"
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
  boundedGoogleRows,
  chargedGoogleRead,
  type GoogleCall,
  type GoogleReadOutcome,
  googleActionContextOf,
  googleReadTokenOf,
  googleReportingIntegrationOf,
  readGoogleLevelEntities,
  workspaceTimezoneOf,
} from "./google-reporting-access"
import { mutationGenerationOf } from "./mutation-generation"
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
 * are not read. Row actions (§3, docs v25): the own status of every level
 * (ENABLED / PAUSED), the name of a campaign and an ad group (an ad's name
 * cannot change), the campaign's budget and dates, removal; no copy (§5).
 * Of these only the status is performed here (`updateEntityStatus`).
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
  actions: {
    status: ALL_LEVELS,
    rename: ["campaign", "adSet"],
    budget: ["campaign"],
    schedule: ["campaign"],
    delete: ALL_LEVELS,
  },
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
        ctx: await googleActionContextOf(call),
        props: { ...props, withReach: reachStateOf(level, range) === "read" },
      }),
  })
  if ("failure" in metrics) {
    return metrics
  }
  const rows = boundedGoogleRows({ value: metrics.value.rows })
  if ("failure" in rows) {
    return rows
  }
  const purchases = boundedGoogleRows(
    await chargedGoogleRead({
      ...call,
      read: async () =>
        integrationGoogleAds.runAction("getLevelPurchases", {
          ctx: await googleActionContextOf(call),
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
    const read = await readGoogleLevelEntities(call, level)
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
      await mutationGenerationOf("google", integration.customerId),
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
  updateEntityStatus: updateGoogleEntityStatus,
  readEntityStatuses: readGoogleEntityStatuses,
  readRecommendations: readGoogleRecommendations,
} as const satisfies AdsReportingAdapter<typeof readGoogleNetworkLevel>
