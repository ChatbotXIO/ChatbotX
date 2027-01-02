import type {
  FacebookReportingAdSetInsight,
  FacebookReportingCampaignInsight,
} from "@chatbotx.io/integration-facebook-ads"
import { z } from "zod"
import {
  readMetaEntityLive,
  updateMetaEntity,
} from "../ads-entity-management/meta-entity-change"
import {
  deleteMetaEntity,
  duplicateMetaEntity,
} from "../ads-entity-management/meta-entity-structure"
import { readMetaRecommendations } from "../ads-entity-management/meta-recommendations"
import {
  metaInventoryStatusFields,
  readMetaEntityStatuses,
  updateMetaEntityStatus,
} from "../ads-entity-management/meta-status"
import { logger } from "../logger"
import { serveAdReportSnapshot } from "./ad-performance-report"
import {
  adAccountsOf,
  excludedOf,
  isTransientExclusion,
  PARTIAL_FRESH_MS,
  readAccountParts,
  unusableReadOf,
} from "./ad-performance-report-accounts"
import { statusOfEffectiveStatus } from "./ad-performance-report-query"
import {
  BUILD_RATE_LIMITED,
  failureOf,
  isBuildAllowed,
  type ReadResult,
  readAdSetInsights,
  readCampaignInsights,
} from "./ad-performance-report-reads"
import {
  MAX_SNAPSHOT_BYTES,
  networkMetricsOf,
  type Snapshot,
  type SnapshotRow,
  textEncoder,
} from "./ad-performance-report-rows"
import {
  type AdPerformanceReportFailure,
  type AdsBudget,
  type AdsLevel,
  defaultCurrencyOf,
  type NetworkMetrics,
  networkMetricsShape,
  type ParsedReportRangeInput,
  type ReportAdAccount,
} from "./ad-performance-report-schema"
import {
  type BuildOutcome,
  failed,
  type SnapshotMeta,
} from "./ad-performance-snapshot-store"
import { resolveTimezone } from "./date-range"
import { readMetaEntities } from "./meta-entities"
import type {
  AdsAccountReadScope,
  AdsCapabilities,
  AdsEntity,
  AdsLevelInsight,
  AdsNetworkRow,
  AdsReportingAdapter,
} from "./network-adapter"
import {
  type AccountGroup,
  availableCurrenciesOf,
  type ReportAccountScope,
  resolveReportAccountScope,
} from "./report-account-scope"
import { openReportSources, type ReportOpening } from "./report-opening"
import {
  reportKeyHash,
  type ServedReport,
  serveCoalescedReport,
} from "./report-serve"
import type { ReportingSources } from "./reporting-sources"

/** Bump when a level snapshot's shape or its fields change: old snapshots become unreachable. */
const LEVEL_FIELDS_VERSION = 1

const ALL_LEVELS = ["campaign", "adSet", "ad"] as const

const summed = { levels: ALL_LEVELS, aggregation: "sum" } as const
const ratio = { levels: ALL_LEVELS, aggregation: "ratio" } as const
const perRow = {
  levels: ALL_LEVELS,
  aggregation: "none",
  totals: "none",
} as const

/** Meta's columns (`ads-api-map.md` §1) and row actions (§3) per level. */
const META_CAPABILITIES: AdsCapabilities = {
  columns: {
    spend: { ...summed, totals: "sameCurrency" },
    impressions: { ...summed, totals: "sameCurrency" },
    cpm: { ...ratio, totals: "sameCurrency" },
    reach: perRow,
    frequency: perRow,
    clicks: { ...summed, totals: "singleNetwork" },
    ctr: { ...ratio, totals: "singleNetwork" },
    cpc: { ...ratio, totals: "singleNetwork" },
    linkClicks: { ...summed, totals: "singleNetwork" },
    linkCtr: { ...ratio, totals: "singleNetwork" },
    linkCpc: { ...ratio, totals: "singleNetwork" },
    messagingConversationsStarted: { ...summed, totals: "singleNetwork" },
    newMessagingConversations: { ...summed, totals: "singleNetwork" },
    leads: { ...summed, totals: "singleNetwork" },
    purchases: { ...summed, totals: "singleNetwork" },
    purchaseValue: { ...summed, totals: "singleNetwork" },
    purchaseRoas: { ...ratio, totals: "singleNetwork" },
    comments: { ...summed, totals: "singleNetwork" },
    budget: perRow,
    budgetRemaining: perRow,
    deliveryStatus: perRow,
    review: { levels: ["ad"], aggregation: "none", totals: "none" },
  },
  actions: {
    status: ALL_LEVELS,
    rename: ALL_LEVELS,
    budget: ["campaign", "adSet"],
    schedule: ["adSet"],
    copy: ALL_LEVELS,
    delete: ALL_LEVELS,
    preview: ["ad"],
  },
}

/** A child shows the campaign's budget when it is set there, else the ad set's: Meta never sets both. */
const inheritedBudget = (
  campaign: AdsBudget | null | undefined,
  adSet: AdsBudget | null | undefined,
): AdsBudget | null => campaign ?? adSet ?? null

const insightOf = (
  level: AdsLevel,
  id: string,
  row: FacebookReportingCampaignInsight | FacebookReportingAdSetInsight,
  names: { name: string | undefined; adSetId?: string; adSetName?: string },
): AdsLevelInsight => ({
  level,
  id,
  name: names.name ?? null,
  campaignId: row.campaign_id ?? null,
  campaignName: row.campaign_name ?? null,
  adSetId: names.adSetId ?? null,
  adSetName: names.adSetName ?? null,
  metrics: networkMetricsOf(row),
})

/** Meta's own insights of a parent level (the ads' come with the ad snapshot). */
async function readInsights(
  scope: AdsAccountReadScope,
  range: { from: string; to: string },
  level: Exclude<AdsLevel, "ad">,
): Promise<ReadResult<AdsLevelInsight[]>> {
  switch (level) {
    case "campaign": {
      const read = await readCampaignInsights(scope, range)
      return read.status === "ok"
        ? {
            status: "ok",
            value: read.value.data.map((row) =>
              insightOf(level, row.campaign_id, row, {
                name: row.campaign_name,
              }),
            ),
          }
        : read
    }
    case "adSet": {
      const read = await readAdSetInsights(scope, range)
      return read.status === "ok"
        ? {
            status: "ok",
            value: read.value.data.map((row) =>
              insightOf(level, row.adset_id, row, {
                name: row.adset_name,
                adSetId: row.adset_id,
                adSetName: row.adset_name,
              }),
            ),
          }
        : read
    }
    default:
      return level satisfies never
  }
}

type Stored<T> = T & { adAccountId: string }

/** The level's entities (and their parents', for the budget a child inherits) and, for campaign and ad set, Meta's insights at that level. */
export type LevelSnapshot = SnapshotMeta & {
  level: AdsLevel
  currency: string
  timezone: string
  adAccounts?: ReportAdAccount[]
  accountsComplete?: false
  entities: Stored<AdsEntity>[]
  insights: Stored<AdsLevelInsight>[]
}

/** What each level reads per account: its own entities and insights, plus the parents a child's budget comes from. The ads' insights are the ad snapshot's. */
const ENTITY_LEVELS_READ: Record<AdsLevel, readonly AdsLevel[]> = {
  campaign: ["campaign"],
  adSet: ["adSet", "campaign"],
  ad: ["adSet", "campaign"],
}

type LevelPart = Pick<LevelSnapshot, "entities" | "insights">

async function readLevelPart(
  scope: AdsAccountReadScope,
  range: { from: string; to: string },
  level: AdsLevel,
  withInsights: boolean,
): Promise<ReadResult<LevelPart>> {
  const [insights, ...entityReads] = await Promise.all([
    withInsights && level !== "ad"
      ? readInsights(scope, range, level)
      : Promise.resolve({ status: "ok", value: [] } as const),
    ...ENTITY_LEVELS_READ[level].map((entityLevel) =>
      readMetaEntities(scope, entityLevel),
    ),
  ])
  if (insights.status !== "ok") {
    return insights
  }
  const entities: Stored<AdsEntity>[] = []
  for (const read of entityReads) {
    if (read.status !== "ok") {
      return read
    }
    entities.push(
      ...read.value.map((entity) => ({
        ...entity,
        adAccountId: scope.adAccountId,
      })),
    )
  }
  return {
    status: "ok",
    value: {
      entities,
      insights: insights.value.map((insight) => ({
        ...insight,
        adAccountId: scope.adAccountId,
      })),
    },
  }
}

/** A single-account scope as a group of one, so every level snapshot is read the same way (bounded, with exclusions). */
function groupOf(
  scope: ReportAccountScope,
  sources: ReportingSources,
): AccountGroup | null {
  if (scope.kind === "currency") {
    return scope
  }
  const account = sources.accounts.find(({ id }) => id === scope.adAccountId)
  return account
    ? {
        currency: account.currency,
        accounts: [account],
        accountsComplete: true,
        timezone: resolveTimezone(account.timezone),
      }
    : null
}

/**
 * The level snapshot over one currency group: each account's entities and
 * insights (3 accounts at a time, each through its gates and caches). An
 * account that cannot be read is left out and listed; with a temporary
 * failure and an older snapshot, the build fails so that one is served stale.
 * More than the row bound or the byte cap is `tooLarge`.
 */
async function buildLevelSnapshot(input: {
  request: ParsedReportRangeInput
  opening: ReportOpening
  level: AdsLevel
  withInsights: boolean
  hasStale: boolean
}): Promise<BuildOutcome<LevelSnapshot, AdPerformanceReportFailure>> {
  const { request, opening, level, withInsights, hasStale } = input
  const group = groupOf(opening.accountScope, opening.sources)
  if (!group) {
    return failed({ state: "adAccountNotFound" })
  }
  const reads = await readAccountParts({
    workspaceId: request.workspaceId,
    group,
    sources: opening.sources,
    readPart: async ({ scope, budget }) => {
      const read = await readLevelPart(
        { ...scope, currency: group.currency },
        request,
        level,
        withInsights,
      )
      if (read.status !== "ok") {
        return read
      }
      const ids = [...read.value.entities, ...read.value.insights].map(
        (row) => `${row.level}:${row.id}`,
      )
      return budget.take(ids)
        ? read
        : { status: "tooLarge", reason: "tooManyAds" }
    },
  })
  if ("failure" in reads) {
    return failed(failureOf(reads.failure))
  }
  const { outcomes } = reads
  const excluded = excludedOf(outcomes)
  const parts = outcomes.flatMap((outcome) =>
    outcome.kind === "ok" ? [outcome.part] : [],
  )
  if (
    parts.length === 0 ||
    (hasStale &&
      excluded.some((account) => isTransientExclusion(account.reason)))
  ) {
    return failed(failureOf(unusableReadOf(excluded)))
  }
  const body = {
    entities: parts.flatMap((part) => part.entities),
    insights: parts.flatMap((part) => part.insights),
  }
  const bytes = textEncoder.encode(JSON.stringify(body)).length
  if (bytes > MAX_SNAPSHOT_BYTES) {
    return failed({ state: "tooLarge", reason: "tooMuchData" })
  }
  const isGroup = opening.accountScope.kind === "currency"
  return {
    kind: "snapshot",
    snapshot: {
      id: crypto.randomUUID(),
      builtAt: Date.now(),
      bytes,
      ...(excluded.length > 0 || !group.accountsComplete
        ? { freshForMs: PARTIAL_FRESH_MS }
        : {}),
      ...(group.accountsComplete ? {} : { accountsComplete: false as const }),
      ...(isGroup ? { adAccounts: adAccountsOf(group, outcomes) } : {}),
      level,
      currency: group.currency,
      timezone: group.timezone,
      ...body,
    },
  }
}

/**
 * One coalesced level snapshot per key (level, account scope, range, fields
 * version, sources), built within the workspace's shared build budget. The ad
 * level never reads level insights (the ad snapshot has the ads' numbers), so
 * it has one key whatever the caller asked for.
 */
async function serveLevelSnapshot(
  request: ParsedReportRangeInput,
  opening: ReportOpening,
  level: AdsLevel,
  wantsInsights: boolean,
): Promise<ServedReport<LevelSnapshot>> {
  const withInsights = wantsInsights && level !== "ad"
  const keyHash = await reportKeyHash(
    withInsights || level === "ad"
      ? `level:${level}`
      : `level:${level}:entities`,
    request,
    opening,
    LEVEL_FIELDS_VERSION,
  )
  return await serveCoalescedReport<LevelSnapshot>({
    workspaceId: request.workspaceId,
    keyHash,
    build: async (hasStale) => {
      if (!(await isBuildAllowed(request.workspaceId))) {
        return failed(BUILD_RATE_LIMITED)
      }
      return await buildLevelSnapshot({
        request,
        opening,
        level,
        withInsights,
        hasStale,
      })
    },
  })
}

const networkMetricsSchema = z.object(networkMetricsShape)

/** The network's numbers of an ad row, without our conversation counts. */
export const networkMetricsOfRow = (row: SnapshotRow): NetworkMetrics =>
  networkMetricsSchema.parse(row)

const byId = (entities: Stored<AdsEntity>[], level: AdsLevel) =>
  new Map(
    entities
      .filter((entity) => entity.level === level)
      .map((entity) => [entity.id, entity]),
  )

/** The ads' rows with the budget of their campaign or ad set. */
function adRowsOf(ads: Snapshot, level: LevelSnapshot): AdsNetworkRow[] {
  const campaigns = byId(level.entities, "campaign")
  const adSets = byId(level.entities, "adSet")
  return ads.rows.map((row) => ({
    network: "meta",
    level: "ad",
    id: row.adId,
    name: row.adName,
    campaignId: row.campaignId,
    campaignName: row.campaignName,
    adSetId: row.adSetId,
    adSetName: row.adSetName,
    adAccountId: row.adAccountId,
    currency: ads.currency,
    configuredStatus: row.configuredStatus,
    effectiveStatus: row.providerStatus,
    status: row.status,
    issues: row.issues,
    reviewFeedback: row.reviewFeedback,
    budget: inheritedBudget(
      row.campaignId === null ? null : campaigns.get(row.campaignId)?.budget,
      row.adSetId === null ? null : adSets.get(row.adSetId)?.budget,
    ),
    schedule: null,
    hadDelivery: row.hadDelivery,
    metrics: networkMetricsOfRow(row),
  }))
}

/** The campaign or ad set rows: every listed entity and every one with delivery (archived or deleted ones come from the insights alone). */
function levelRowsOf(snapshot: LevelSnapshot): AdsNetworkRow[] {
  const { level } = snapshot
  const own = byId(snapshot.entities, level)
  const campaigns = byId(snapshot.entities, "campaign")
  const insights = new Map(
    snapshot.insights.map((insight) => [insight.id, insight]),
  )
  const ids = new Set([...own.keys(), ...insights.keys()])
  return [...ids].flatMap((id): AdsNetworkRow[] => {
    const entity = own.get(id)
    const insight = insights.get(id)
    const known = entity ?? insight
    if (!known) {
      return []
    }
    const campaignId = known.campaignId
    const campaign = campaignId === null ? undefined : campaigns.get(campaignId)
    const effectiveStatus = entity?.effectiveStatus ?? null
    return [
      {
        network: "meta",
        level,
        id,
        name: known.name ?? insight?.name ?? null,
        campaignId,
        campaignName: campaign?.name ?? insight?.campaignName ?? null,
        adSetId: known.adSetId,
        adSetName: known.adSetName ?? insight?.adSetName ?? null,
        adAccountId: known.adAccountId,
        currency: snapshot.currency,
        configuredStatus: entity?.configuredStatus ?? null,
        effectiveStatus,
        status: statusOfEffectiveStatus(effectiveStatus ?? undefined),
        issues: entity?.issues ?? [],
        reviewFeedback: [],
        budget:
          level === "campaign"
            ? (entity?.budget ?? null)
            : inheritedBudget(campaign?.budget, entity?.budget),
        schedule: entity?.schedule ?? null,
        hadDelivery: insight !== undefined,
        metrics: insight?.metrics ?? networkMetricsOf(undefined),
      },
    ]
  })
}

/** One currency group of Meta for the attribution report; see `network-adapter.ts`. */
export type MetaNetworkGroup = {
  currency: string
  /** The group's accounts in the sources: all left out when the group fails. */
  accountCount: number
  ads: ServedReport<Snapshot>
  level: ServedReport<LevelSnapshot>
  /** The level's rows when both parts were served, else null. */
  rows: AdsNetworkRow[] | null
}

const UNAVAILABLE: AdPerformanceReportFailure = {
  state: "unavailable",
  reason: "providerUnavailable",
}

/** A thrown read is that part's `unavailable` (logged), never the whole report's. */
async function servedSafely<S>(
  workspaceId: string,
  serve: () => Promise<ServedReport<S>>,
): Promise<ServedReport<S>> {
  try {
    return await serve()
  } catch (err) {
    logger.error({ err, workspaceId }, "Meta level read failed")
    return { failure: UNAVAILABLE }
  }
}

function rowsOf(
  level: AdsLevel,
  ads: ServedReport<Snapshot>,
  levelServed: ServedReport<LevelSnapshot>,
): AdsNetworkRow[] | null {
  if ("failure" in ads || "failure" in levelServed) {
    return null
  }
  return level === "ad"
    ? adRowsOf(ads.snapshot, levelServed.snapshot)
    : levelRowsOf(levelServed.snapshot)
}

/**
 * Meta's rows of one level for the attribution report, per currency group
 * (the default currency first): the sources are resolved once, every group's
 * scope from them, then each group's ad and level snapshots are served side
 * by side, one group after the other. No inbox or channel: the network's
 * delivery is always the whole entity's. `withLevelInsights: false` reads the
 * level's entities only (no Meta insights call at that level), for a caller
 * that sums the ads itself: the rows then carry no level delivery.
 */
export async function readMetaNetworkLevel(input: {
  workspaceId: string
  from: string
  to: string
  level: AdsLevel
  withLevelInsights: boolean
  /** Only this ad account (one group of one): the others are never read. Without it, every account, per currency. */
  adAccountId?: string
}): Promise<
  | { failure: AdPerformanceReportFailure }
  | { sources: ReportingSources; groups: MetaNetworkGroup[] }
> {
  const request = {
    workspaceId: input.workspaceId,
    network: "meta" as const,
    from: input.from,
    to: input.to,
  }
  const opened = await openReportSources(request)
  if ("failure" in opened) {
    return opened
  }
  const { sources } = opened
  if (sources.accounts.length === 0) {
    // No account to group: the scope resolution says why.
    const resolved = await resolveReportAccountScope(request, sources)
    return { failure: "failure" in resolved ? resolved.failure : UNAVAILABLE }
  }
  const readGroup = async (
    groupRequest: ParsedReportRangeInput,
    currency: string,
    accountCount: number,
  ): Promise<MetaNetworkGroup> => {
    const resolved = await resolveReportAccountScope(groupRequest, sources)
    if ("failure" in resolved) {
      return {
        currency,
        accountCount,
        ads: resolved,
        level: resolved,
        rows: null,
      }
    }
    const opening: ReportOpening = { sources, accountScope: resolved.scope }
    const [ads, level] = await Promise.all([
      servedSafely(input.workspaceId, () =>
        serveAdReportSnapshot(groupRequest, opening),
      ),
      servedSafely(input.workspaceId, () =>
        serveLevelSnapshot(
          groupRequest,
          opening,
          input.level,
          input.withLevelInsights,
        ),
      ),
    ])
    return {
      currency,
      accountCount,
      ads,
      level,
      rows: rowsOf(input.level, ads, level),
    }
  }
  if (input.adAccountId !== undefined) {
    const account = sources.accounts.find(({ id }) => id === input.adAccountId)
    if (!account) {
      // With a source's list incomplete the account may exist: temporary, not "not found" (as `resolveReportAccountScope`).
      return {
        failure: sources.accountsComplete
          ? { state: "adAccountNotFound" }
          : UNAVAILABLE,
      }
    }
    const group = await readGroup(
      { ...request, adAccountId: account.id },
      account.currency,
      1,
    )
    return { sources, groups: [group] }
  }
  const defaultCurrency = defaultCurrencyOf(sources.accounts)
  const currencies = [
    defaultCurrency,
    ...availableCurrenciesOf(sources.accounts).filter(
      (currency) => currency !== defaultCurrency,
    ),
  ]
  const groups: MetaNetworkGroup[] = []
  // One group at a time, its two snapshots side by side: at most two builds
  // (each 3 accounts at a time) run for one request, whatever the currencies.
  for (const currency of currencies) {
    groups.push(
      await readGroup(
        { ...request, currency },
        currency,
        sources.accounts.filter((account) => account.currency === currency)
          .length,
      ),
    )
  }
  return { sources, groups }
}

export const metaReportingAdapter = {
  network: "meta",
  capabilities: META_CAPABILITIES,
  readLevel: readMetaNetworkLevel,
  updateEntityStatus: updateMetaEntityStatus,
  updateEntity: updateMetaEntity,
  readEntityLive: readMetaEntityLive,
  isLiveReadComplete: true,
  deleteEntity: deleteMetaEntity,
  duplicateEntity: duplicateMetaEntity,
  readEntityStatuses: readMetaEntityStatuses,
  inventoryStatusFields: metaInventoryStatusFields,
  readRecommendations: readMetaRecommendations,
} as const satisfies AdsReportingAdapter<typeof readMetaNetworkLevel>
