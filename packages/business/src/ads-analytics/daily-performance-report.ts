import {
  countConversationsByDayAndAd,
  countConversionEventsByDayAndAd,
} from "../ads-conversion"
import { serveAdReportSnapshot } from "./ad-performance-report"
import {
  excludedOf,
  isPartialReport,
  isTransientExclusion,
  PARTIAL_FRESH_MS,
  readAccountParts,
  unusableReadOf,
} from "./ad-performance-report-accounts"
import {
  createReadScope,
  failureOf,
  type ReadResult,
  type ReadScope,
  readAccountInsights,
  type UnavailableFailure,
} from "./ad-performance-report-reads"
import { type Snapshot, textEncoder } from "./ad-performance-report-rows"
import type {
  AdPerformanceReportFailure,
  ParsedReportRangeInput,
  ReportAdAccount,
} from "./ad-performance-report-schema"
import {
  type BuildOutcome,
  failed,
  type SnapshotMeta,
} from "./ad-performance-snapshot-store"
import { enumerateDateKeys } from "./date-range"
import type { AccountGroup } from "./report-account-scope"
import { funnelRangeOf } from "./report-inbox-scope"
import { guardReport, openReport, type ReportOpening } from "./report-opening"
import {
  accountIdsOf,
  readyReportTail,
  reportKeyHash,
  serveCoalescedReport,
} from "./report-serve"
import {
  type DailyPerformancePoint,
  type DailyPerformanceReport,
  type DailyPerformanceReportInput,
  dailyPerformanceReportInputSchema,
  type ReadyDailyPerformanceReport,
} from "./reporting-schema"
import {
  createReportRequestScope,
  type ReportingSources,
} from "./reporting-sources"
import {
  LIVE_PROVENANCE,
  type PartProvenance,
  provenanceOfParts,
  withoutReach,
} from "./stored-insights/provenance"
import {
  readStoredDailySpend,
  type StoredReadPlan,
  storedReadPlanOf,
} from "./stored-insights/stored-ad-insights"

/** What a chart stores: no `availableCurrencies` (read from the sources on every request). */
type DailySnapshot = SnapshotMeta &
  Pick<
    ReadyDailyPerformanceReport,
    | "timezone"
    | "currency"
    | "points"
    | "adAccounts"
    | "accountsComplete"
    | "insights"
  >

type Outcome = BuildOutcome<DailySnapshot, AdPerformanceReportFailure>

type DailyInsights = Extract<
  Awaited<ReturnType<typeof readAccountInsights>>,
  { status: "ok" }
>["value"]

const spendByDateOf = (insights: DailyInsights): Map<string, number> =>
  new Map(
    insights.data.flatMap((row) =>
      row.date_start === undefined
        ? []
        : [[row.date_start, row.spend] as const],
    ),
  )

type DayCounts = Pick<
  DailyPerformancePoint,
  "conversations" | "leads" | "otherConversations" | "purchases"
>

/**
 * Per day: the conversations of the ads in `adIds` plus the ones with no ad id,
 * and those of every other ad apart (counted once and split). Leads and
 * purchases are one read of the conversion events (limited to their raw
 * history), of every ad unless `eventsOfReportAdsOnly`.
 */
async function countsByDate(input: {
  request: ParsedReportRangeInput
  opening: ReportOpening
  timezone: string
  adIds: ReadonlySet<string>
  eventsOfReportAdsOnly: boolean
}): Promise<Map<string, DayCounts>> {
  const { request, opening, timezone, adIds, eventsOfReportAdsOnly } = input
  const range = funnelRangeOf(request, timezone, opening.inboxScope)
  const [conversationRows, eventRows] = await Promise.all([
    countConversationsByDayAndAd(range),
    countConversionEventsByDayAndAd(range),
  ])
  const inReport = (adId: string | null): boolean =>
    adId === null || adIds.has(adId)
  const byDate = new Map<string, DayCounts>()
  const day = (date: string): DayCounts => {
    const counts = byDate.get(date) ?? {
      conversations: 0,
      leads: 0,
      purchases: 0,
      otherConversations: 0,
    }
    byDate.set(date, counts)
    return counts
  }
  for (const row of conversationRows) {
    const counts = day(row.date)
    if (inReport(row.adId)) {
      counts.conversations += row.conversations
    } else {
      counts.otherConversations += row.conversations
    }
  }
  for (const row of eventRows) {
    if (!eventsOfReportAdsOnly || inReport(row.adId)) {
      day(row.date).leads += row.leads
      day(row.date).purchases += row.purchases
    }
  }
  return byDate
}

type DailySpend = {
  /** One entry per account in the sums. */
  spendByDate: { spend: Map<string, number>; provenance: PartProvenance }[]
  adAccounts?: ReportAdAccount[]
}

type AccountSpend = DailySpend["spendByDate"][number]

/**
 * The daily spend of one ad account: our stored days when they cover the whole
 * range (no network call), else the network's read; a failed read is the
 * chart's answer.
 */
async function readAccountSpend(
  request: ParsedReportRangeInput,
  scope: ReadScope,
  readPlan: StoredReadPlan,
): Promise<ReadResult<AccountSpend>> {
  const stored = readPlan.storedAccountKeys.has(scope.adAccountId)
    ? await readStoredDailySpend({
        workspaceId: request.workspaceId,
        accountKey: scope.adAccountId,
        range: request,
      })
    : null
  if (stored) {
    return {
      status: "ok",
      value: {
        spend: stored.spendByDate,
        provenance: {
          delivery: "stored",
          dataAsOf: stored.dataAsOf,
          isDelayed: stored.isDelayed,
          reach: "live",
        },
      },
    }
  }
  const read = await readAccountInsights(scope, {
    ...request,
    timeIncrement: 1,
  })
  return read.status === "ok"
    ? {
        status: "ok",
        value: {
          spend: spendByDateOf(read.value),
          provenance: LIVE_PROVENANCE,
        },
      }
    : read
}

/**
 * The daily spend of the accounts the ad report included. An account whose read
 * fails is left out and listed, unless the failure is temporary and an older
 * complete chart (`hasStale`) can be served instead.
 */
async function readGroupSpend(input: {
  request: ParsedReportRangeInput
  sources: ReportingSources
  group: AccountGroup
  adAccounts: ReportAdAccount[]
  readPlan: StoredReadPlan
  hasStale: boolean
}): Promise<ReadResult<DailySpend>> {
  const { request, sources, group, adAccounts, readPlan, hasStale } = input
  const included = new Set(
    adAccounts.flatMap((account) => (account.included ? [account.id] : [])),
  )
  const reads = await readAccountParts({
    workspaceId: request.workspaceId,
    group: {
      ...group,
      accounts: group.accounts.filter((account) => included.has(account.id)),
    },
    sources,
    readPart: ({ scope }) => readAccountSpend(request, scope, readPlan),
  })
  if ("failure" in reads) {
    return reads.failure
  }
  const excluded = excludedOf(reads.outcomes)
  const spendByDate = reads.outcomes.flatMap((outcome) =>
    outcome.kind === "ok" ? [outcome.part] : [],
  )
  if (
    spendByDate.length === 0 ||
    (hasStale &&
      excluded.some((account) => isTransientExclusion(account.reason)))
  ) {
    return unusableReadOf(excluded)
  }
  const reasonById = new Map(
    excluded.map(({ account, reason }) => [account.id, reason]),
  )
  return {
    status: "ok",
    value: {
      spendByDate,
      adAccounts: adAccounts.map((account) => {
        const reason = reasonById.get(account.id)
        return reason ? { ...account, included: false, reason } : account
      }),
    },
  }
}

/** The request picked one ad account out of several; asking for the workspace's only account is asking for everything. */
const isOneOfSeveralAccounts = (
  adAccountId: string | undefined,
  { accounts, accountsComplete }: ReportingSources,
): boolean =>
  adAccountId !== undefined &&
  !(
    accountsComplete &&
    accounts.length === 1 &&
    accounts[0]?.id === adAccountId
  )

const sumByDate = (
  parts: { spend: Map<string, number> }[],
): Map<string, number> => {
  const total = new Map<string, number>()
  for (const part of parts) {
    for (const [date, spend] of part.spend) {
      total.set(date, (total.get(date) ?? 0) + spend)
    }
  }
  return total
}

/** Why the ad report left an account out, when that may pass. */
const transientExclusionOf = (report: Snapshot) =>
  report.adAccounts
    ?.flatMap(({ reason }) => (reason ? [reason] : []))
    .find(isTransientExclusion)

/**
 * The chart of `report`: its currency, timezone, accounts and ad ids come from
 * the ad report's snapshot, so the ads are not read again; only the daily
 * insights of the included accounts and the per-day conversation counts are.
 * `hasStale`: an older complete chart exists, so a temporary failure fails the
 * build and that chart is served as stale. `staleFailure`: the ad report was
 * itself served stale: with an older chart that is the failure; without one the
 * chart is built but fresh for a minute only.
 */
async function buildDailySnapshot(input: {
  request: ParsedReportRangeInput
  opening: ReportOpening
  report: Snapshot
  staleFailure: UnavailableFailure | undefined
  readPlan: StoredReadPlan
  hasStale: boolean
}): Promise<Outcome> {
  const { request, opening, report, staleFailure, readPlan, hasStale } = input
  const { accountScope, sources } = opening

  if (hasStale && staleFailure) {
    return failed(staleFailure)
  }
  const transient = transientExclusionOf(report)
  if (hasStale && transient) {
    return failed({ state: "unavailable", reason: transient })
  }

  let spend: ReadResult<DailySpend>
  if (accountScope.kind === "account") {
    const read = await readAccountSpend(
      request,
      createReadScope(
        {
          workspaceId: request.workspaceId,
          adAccountId: accountScope.adAccountId,
        },
        sources,
        createReportRequestScope(),
      ),
      readPlan,
    )
    spend =
      read.status === "ok"
        ? { status: "ok", value: { spendByDate: [read.value] } }
        : read
  } else {
    spend = await readGroupSpend({
      request,
      sources,
      group: accountScope,
      adAccounts: report.adAccounts ?? [],
      readPlan,
      hasStale,
    })
  }
  if (spend.status !== "ok") {
    return failed(failureOf(spend))
  }

  const { adAccounts } = spend.value
  // An account left out of the spend is left out of the counts too: its ads count as other.
  const excludedIds = new Set(
    adAccounts?.flatMap(({ id, included }) => (included ? [] : [id])),
  )
  const counts = await countsByDate({
    request,
    opening,
    timezone: report.timezone,
    adIds: new Set([
      ...report.rows
        .filter((row) => !excludedIds.has(row.adAccountId))
        .map((row) => row.adId),
      ...report.quietAdIds,
    ]),
    eventsOfReportAdsOnly: isOneOfSeveralAccounts(request.adAccountId, sources),
  })
  const totalSpend = sumByDate(spend.value.spendByDate)
  const points: DailyPerformancePoint[] = enumerateDateKeys(
    request.from,
    request.to,
  ).map((date) => ({
    date,
    spend: totalSpend.get(date) ?? 0,
    conversations: 0,
    leads: 0,
    purchases: 0,
    otherConversations: 0,
    ...counts.get(date),
  }))

  const coverage = {
    ...(adAccounts ? { adAccounts } : {}),
    ...(report.accountsComplete === false
      ? { accountsComplete: false as const }
      : {}),
  }
  return {
    kind: "snapshot",
    snapshot: {
      id: crypto.randomUUID(),
      builtAt: Date.now(),
      bytes: textEncoder.encode(JSON.stringify(points)).length,
      ...(staleFailure || isPartialReport(coverage)
        ? { freshForMs: PARTIAL_FRESH_MS }
        : {}),
      insights: withoutReach(
        provenanceOfParts(
          spend.value.spendByDate.map(({ provenance }) => provenance),
        ),
      ),
      timezone: report.timezone,
      currency: report.currency,
      points,
      ...coverage,
    },
  }
}

/** Bump when the stored shape changes: old charts become unreachable. */
const DAILY_FIELDS_VERSION = 7

/**
 * Spend, conversations, leads, purchases and the conversations of other ads per day of one ad account or one currency's accounts
 * (the Overview chart). It is built from the ad report's snapshot of the same
 * input (currency, timezone, accounts, ad ids), so only the daily spend and the
 * per-day conversation counts are read on top of it. Same `state` semantics as
 * the ad report; a chart that leaves an account out is fresh for a minute only.
 */
export function getDailyPerformanceReport(
  raw: DailyPerformanceReportInput,
): Promise<DailyPerformanceReport> {
  const input = dailyPerformanceReportInputSchema.parse(raw)
  return guardReport(input.workspaceId, async () => {
    const opening = await openReport(input)
    if ("failure" in opening) {
      return opening.failure
    }
    const readPlan = await storedReadPlanOf({
      workspaceId: input.workspaceId,
      accountKeys: accountIdsOf(opening),
      range: input,
    })
    const keyHash = await reportKeyHash(
      "daily",
      input,
      opening,
      DAILY_FIELDS_VERSION,
      readPlan.key,
    )
    const served = await serveCoalescedReport<DailySnapshot>({
      workspaceId: input.workspaceId,
      keyHash,
      build: async (hasStale) => {
        const report = await serveAdReportSnapshot(input, opening)
        if ("failure" in report) {
          return failed(report.failure)
        }
        return await buildDailySnapshot({
          request: input,
          opening,
          report: report.snapshot,
          staleFailure: report.staleFailure,
          readPlan,
          hasStale,
        })
      },
    })
    if ("failure" in served) {
      return served.failure
    }
    const { snapshot } = served
    return {
      state: "ready",
      timezone: snapshot.timezone,
      currency: snapshot.currency,
      points: snapshot.points,
      insights: snapshot.insights,
      ...readyReportTail(snapshot, opening, served.staleFailure),
    }
  })
}
