import {
  type AccountAd,
  type FacebookAccountInsight,
  type FacebookReportingAdInsight,
  listAdsByIds,
} from "@chatbotx.io/integration-facebook-ads"
import { countConversationsByAd } from "../ads-conversion"
import { logger } from "../logger"
import {
  type AdIdBudget,
  adAccountsOf,
  excludedOf,
  isTransientExclusion,
  MAX_AGGREGATE_ROWS,
  PARTIAL_FRESH_MS,
  readAccountParts,
  unusableReadOf,
} from "./ad-performance-report-accounts"
import {
  failureOf,
  type ReadResult,
  type ReadScope,
  readAccountInsights,
  readAccountReach,
  readAdInsights,
  readAdReach,
  readInventory,
  readThroughCandidates,
  TOO_MANY_ADS,
} from "./ad-performance-report-reads"
import {
  conversationsOf,
  type LookedAd,
  MAX_SNAPSHOT_BYTES,
  rowOf,
  type Snapshot,
  type SnapshotRow,
  textEncoder,
  totalsOfAccountInsights,
  totalsOfRows,
} from "./ad-performance-report-rows"
import {
  type AdPerformanceReportFailure,
  MAX_LISTED_ADS,
  type ParsedReportRangeInput,
} from "./ad-performance-report-schema"
import { type BuildOutcome, failed } from "./ad-performance-snapshot-store"
import type { AccountGroup } from "./report-account-scope"
import { funnelRangeOf, type ReportInboxScope } from "./report-inbox-scope"
import type { ReportingSources } from "./reporting-sources"
import {
  LIVE_PROVENANCE,
  type PartProvenance,
  provenanceOfParts,
} from "./stored-insights/provenance"
import {
  NO_STORED_SUMS,
  readStoredAdRange,
  type StoredAdRead,
  type StoredReadPlan,
  toAccountInsight,
  toAdInsight,
} from "./stored-insights/stored-ad-insights"

/** What one ad account contributes: its ads and its account-level totals. */
export type AdAccountPart = {
  inventoryById: Map<string, AccountAd>
  insightById: Map<string, FacebookReportingAdInsight>
  lookedById: Map<string, LookedAd>
  /** The account's own totals row; none when its totals are not read (inbox mode) or it had no delivery. */
  accountInsight: FacebookAccountInsight | undefined
  provenance: PartProvenance
}

export type AdReadContext = {
  input: ParsedReportRangeInput
  inboxScope: ReportInboxScope | undefined
  /** The accounts the store answers, as the cache key was made: the build reads no other account from it. */
  readPlan: StoredReadPlan
}

/** The ads' numbers of one account: read from the network now, or stored, with where each came from. */
type AdInsightReads =
  | {
      status: "ok"
      value: Pick<
        AdAccountPart,
        "insightById" | "accountInsight" | "provenance"
      >
    }
  | Exclude<ReadResult<unknown>, { status: "ok" }>

/** The ads' numbers and the account totals read from the network, as the report always did. */
async function readLiveInsights(
  { input, inboxScope }: Pick<AdReadContext, "input" | "inboxScope">,
  scope: ReadScope,
): Promise<AdInsightReads> {
  const [adInsights, accountInsights] = await Promise.all([
    readAdInsights(scope, input),
    // The account totals cover ads outside the selected inboxes: not read then.
    inboxScope ? Promise.resolve(null) : readAccountInsights(scope, input),
  ])
  if (adInsights.status !== "ok") {
    return adInsights
  }
  if (accountInsights && accountInsights.status !== "ok") {
    return accountInsights
  }
  return {
    status: "ok",
    value: {
      insightById: new Map(
        adInsights.value.data.map((row) => [row.ad_id, row]),
      ),
      accountInsight: accountInsights?.value.data[0],
      provenance: LIVE_PROVENANCE,
    },
  }
}

/**
 * The ads' numbers from our stored days: the delivery group is the sum of the
 * stored days, reach and frequency (the range's unique people, not addable)
 * are the one number still read from the network, shared across reports. A
 * failed reach read leaves reach null and keeps the stored numbers.
 */
async function readStoredInsights(
  { inboxScope }: Pick<AdReadContext, "inboxScope">,
  scope: ReadScope,
  range: { from: string; to: string },
  stored: StoredAdRead,
): Promise<AdInsightReads> {
  const [adReach, accountReach] = await Promise.all([
    settled(() => readAdReach(scope, range)),
    inboxScope
      ? Promise.resolve(null)
      : settled(() => readAccountReach(scope, range)),
  ])
  // A temporary failure or a too large read only costs the reach; a lost
  // permission is the report's answer, as it is for the inventory read.
  for (const read of [adReach, accountReach]) {
    if (read?.status === "noCandidates" || read?.status === "exhausted") {
      return read
    }
  }
  const reachByAdId =
    adReach?.status === "ok"
      ? new Map(adReach.value.data.map((row) => [row.adId, row]))
      : null
  const accountReachRow =
    accountReach?.status === "ok"
      ? (accountReach.value ?? undefined)
      : undefined
  const isReachRead =
    reachByAdId !== null &&
    (accountReach === null || accountReach.status === "ok")
  // An ad that began delivering after the last sync has no stored day yet, only
  // its reach: it is still in the report, with the stored numbers it lacks unknown.
  const adIds = new Set([
    ...stored.sumsByAdId.keys(),
    ...(reachByAdId?.keys() ?? []),
  ])
  return {
    status: "ok",
    value: {
      insightById: new Map(
        [...adIds].map((adId) => [
          adId,
          toAdInsight(
            adId,
            stored.sumsByAdId.get(adId) ?? NO_STORED_SUMS,
            reachByAdId?.get(adId),
          ),
        ]),
      ),
      accountInsight:
        inboxScope || (stored.totals === null && accountReachRow === undefined)
          ? undefined
          : toAccountInsight(stored.totals ?? NO_STORED_SUMS, accountReachRow),
      provenance: {
        delivery: "stored",
        dataAsOf: stored.dataAsOf,
        isDelayed: stored.isDelayed,
        reach: isReachRead ? "live" : "unavailable",
      },
    },
  }
}

/** A reach read that the cache itself failed (a lock timeout, the store): the reach is unavailable, the stored numbers stand. */
async function settled<T>(
  read: () => Promise<ReadResult<T>>,
): Promise<ReadResult<T> | null> {
  try {
    return await read()
  } catch (err) {
    logger.warn({ err }, "Ad report reach read failed")
    return null
  }
}

/** One ad account's reads: inventory, the ads' numbers (stored when the range is covered, else read) and (not in inbox mode) the account totals, then one batched status lookup. */
export async function readAdAccountPart(
  { input, inboxScope, readPlan }: AdReadContext,
  { scope, budget }: { scope: ReadScope; budget: AdIdBudget },
): Promise<ReadResult<AdAccountPart>> {
  const stored = readPlan.storedAccountKeys.has(scope.adAccountId)
    ? await readStoredAdRange({
        workspaceId: input.workspaceId,
        accountKey: scope.adAccountId,
        range: input,
      })
    : null
  const [inventory, insights] = await Promise.all([
    readInventory(scope),
    stored
      ? readStoredInsights({ inboxScope }, scope, input, stored)
      : readLiveInsights({ input, inboxScope }, scope),
  ])
  if (inventory.status !== "ok") {
    return inventory
  }
  if (insights.status !== "ok") {
    return insights
  }
  const { insightById, accountInsight, provenance } = insights.value

  const inventoryById = new Map(inventory.value.data.map((ad) => [ad.id, ad]))
  const toLookUp = [...insightById.keys()].filter(
    (id) => !inventoryById.has(id),
  )
  // The proven set of this account (inventory or delivery): over the bound on
  // its own, no lookup or funnel read is worth its calls.
  const provenIds = new Set([...inventoryById.keys(), ...insightById.keys()])
  if (provenIds.size > MAX_AGGREGATE_ROWS) {
    return TOO_MANY_ADS
  }
  const lookup =
    toLookUp.length === 0
      ? ({ status: "ok", value: [] } as const)
      : await readThroughCandidates(scope, {
          businessUseCase: "ads_management",
          read: (accessToken, shouldStop) =>
            listAdsByIds({
              accessToken,
              adAccountId: scope.adAccountId,
              adIds: toLookUp,
              // Stored days carry no campaign or ad set, so the lookup reads them. A deleted ad is not
              // returned (`ID_LOOKUP_EFFECTIVE_STATUSES`): live, its row keeps the insights' name and ids;
              // stored, only its id and metrics, with names and parents null.
              withParents: provenance.delivery === "stored",
              withPageIdentity: true,
              shouldStop,
            }),
        })
  if (lookup.status !== "ok") {
    return lookup
  }
  // Counted against the union bound only now: an account left out by a failed read uses none of it.
  if (!budget.take(provenIds)) {
    return TOO_MANY_ADS
  }
  return {
    status: "ok",
    value: {
      inventoryById,
      insightById,
      lookedById: new Map(lookup.value.map((ad) => [ad.id, ad])),
      accountInsight,
      provenance,
    },
  }
}

/**
 * The rows of a report over `parts` (one per ad account; for one account a
 * single part): ONE funnel call counts our conversations for the union of their
 * ads, then each ad becomes a row owned by the first part that names it. The
 * conversations of ads no part names are reported apart (`otherAds`). Narrowed
 * to inboxes, an ad with no conversation there has no row, only its id in
 * `quietAdIds`. A snapshot over the byte cap is `tooLarge`.
 */
export async function buildReportRows({
  input,
  inboxScope,
  timezone,
  parts,
}: Pick<AdReadContext, "input" | "inboxScope"> & {
  timezone: string
  parts: (AdAccountPart & { account: { id: string } })[]
}): Promise<
  | { failure: AdPerformanceReportFailure }
  | {
      rows: SnapshotRow[]
      bytes: number
      unattributed: Snapshot["unattributed"]
      otherAds: Snapshot["otherAds"]
      quietAdIds: string[]
    }
> {
  const owner = new Map<string, (typeof parts)[number]>()
  for (const part of parts) {
    for (const adId of [
      ...part.inventoryById.keys(),
      ...part.insightById.keys(),
    ]) {
      if (!owner.has(adId)) {
        owner.set(adId, part)
      }
    }
  }
  const conversationsById = new Map<string, number>()
  const otherById = new Map<string, number>()
  let unattributed = 0
  const counts = await countConversationsByAd(
    funnelRangeOf(input, timezone, inboxScope),
  )
  for (const row of counts) {
    if (row.adId === null) {
      unattributed += row.conversations
    } else if (owner.has(row.adId)) {
      conversationsById.set(
        row.adId,
        (conversationsById.get(row.adId) ?? 0) + row.conversations,
      )
    } else {
      otherById.set(
        row.adId,
        (otherById.get(row.adId) ?? 0) + row.conversations,
      )
    }
  }

  const rows: SnapshotRow[] = []
  const quietAdIds: string[] = []
  for (const [adId, part] of owner) {
    const conversations = conversationsById.get(adId) ?? 0
    if (inboxScope && conversations === 0) {
      quietAdIds.push(adId)
      continue
    }
    rows.push(
      rowOf(adId, {
        adAccountId: part.account.id,
        inventory: part.inventoryById.get(adId),
        insight: part.insightById.get(adId),
        looked: part.lookedById.get(adId),
        conversations,
      }),
    )
  }
  const otherAds = [...otherById]
    .map(([adId, conversations]) => ({ adId, conversations }))
    .sort((a, b) => b.conversations - a.conversations)
  const otherBody = {
    conversations: otherAds.reduce((sum, ad) => sum + ad.conversations, 0),
    ads: otherAds.slice(0, MAX_LISTED_ADS),
  }
  const body = { rows, otherAds: otherBody, quietAdIds }
  const bytes = textEncoder.encode(JSON.stringify(body)).length
  if (bytes > MAX_SNAPSHOT_BYTES) {
    return { failure: { state: "tooLarge", reason: "tooMuchData" } }
  }
  return { ...body, bytes, unattributed: { conversations: unattributed } }
}

type AggregateBuild = {
  input: ParsedReportRangeInput
  sources: ReportingSources
  group: AccountGroup
  inboxScope: ReportInboxScope | undefined
  readPlan: StoredReadPlan
  /** An older aggregate exists: a temporary failure of one account then serves it as stale instead of leaving the account out. */
  hasStale: boolean
}

/**
 * The aggregate snapshot over the accounts of one currency: each account's
 * parts are read (3 at a time, each through its own gates and caches), then
 * ONE funnel call counts our conversations for the union of their ads. An
 * account that cannot be read is left out and listed; with a temporary failure
 * and an older aggregate to serve, the build fails instead so that one is
 * served as stale.
 */
export async function buildAggregateSnapshot({
  input,
  sources,
  group,
  inboxScope,
  readPlan,
  hasStale,
}: AggregateBuild): Promise<
  BuildOutcome<Snapshot, AdPerformanceReportFailure>
> {
  const { workspaceId } = input
  const reads = await readAccountParts({
    workspaceId,
    group,
    sources,
    readPart: (ctx) => readAdAccountPart({ input, inboxScope, readPlan }, ctx),
  })
  if ("failure" in reads) {
    return failed(failureOf(reads.failure))
  }
  const { outcomes } = reads
  const excluded = excludedOf(outcomes)
  const parts = outcomes.flatMap((outcome) =>
    outcome.kind === "ok"
      ? [{ account: outcome.account, ...outcome.part }]
      : [],
  )
  if (parts.length === 0) {
    return failed(failureOf(unusableReadOf(excluded)))
  }
  if (
    hasStale &&
    excluded.some((account) => isTransientExclusion(account.reason))
  ) {
    return failed(failureOf(unusableReadOf(excluded)))
  }

  const built = await buildReportRows({
    input,
    inboxScope,
    timezone: group.timezone,
    parts,
  })
  if ("failure" in built) {
    return failed(built.failure)
  }
  const { rows, bytes, unattributed, otherAds, quietAdIds } = built
  const insights = provenanceOfParts(parts.map((part) => part.provenance))

  return {
    kind: "snapshot",
    snapshot: {
      id: crypto.randomUUID(),
      builtAt: Date.now(),
      bytes,
      insights,
      ...(excluded.length > 0 ||
      !group.accountsComplete ||
      insights.reach.source === "unavailable"
        ? { freshForMs: PARTIAL_FRESH_MS }
        : {}),
      ...(group.accountsComplete ? {} : { accountsComplete: false as const }),
      adAccount: null,
      currency: group.currency,
      timezone: group.timezone,
      adAccounts: adAccountsOf(group, outcomes),
      totals: inboxScope
        ? totalsOfRows(rows)
        : totalsOfAccountInsights(
            parts.map((part) => part.accountInsight),
            conversationsOf(rows),
          ),
      rows,
      unattributed,
      otherAds,
      quietAdIds,
    },
  }
}
