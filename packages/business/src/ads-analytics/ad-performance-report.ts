import {
  createAdIdBudget,
  MAX_AGGREGATE_ROWS,
  PARTIAL_FRESH_MS,
} from "./ad-performance-report-accounts"
import {
  buildAggregateSnapshot,
  buildReportRows,
  readAdAccountPart,
} from "./ad-performance-report-aggregate"
import { queryRows } from "./ad-performance-report-query"
import {
  BUILD_RATE_LIMITED,
  createReadScope,
  failureOf,
  isBuildAllowed,
  readDetails,
  type UnavailableFailure,
} from "./ad-performance-report-reads"
import {
  conversationsOf,
  metricsOf,
  type Snapshot,
  totalsOfRows,
} from "./ad-performance-report-rows"
import {
  type AdPerformanceReport,
  type AdPerformanceReportFailure,
  type AdPerformanceReportInput,
  adPerformanceReportInputSchema,
  type ParsedAdPerformanceReportInput,
  type ParsedReportRangeInput,
  type ReadyAdPerformanceReport,
} from "./ad-performance-report-schema"
import { type BuildOutcome, failed } from "./ad-performance-snapshot-store"
import { resolveTimezone } from "./date-range"
import { guardReport, openReport, type ReportOpening } from "./report-opening"
import {
  accountIdsOf,
  readyReportTail,
  reportKeyHash,
  type ServedReport,
  serveCoalescedReport,
} from "./report-serve"
import { createReportRequestScope } from "./reporting-sources"
import { provenanceOfParts } from "./stored-insights/provenance"
import {
  type StoredReadPlan,
  storedReadPlanOf,
} from "./stored-insights/stored-ad-insights"

/** Bump when a snapshot's shape or its metric fields change: old snapshots become unreachable. (9: rows carry `pageId`. 10: and `creativeId`, `creativeName`.) */
const FIELDS_VERSION = 10

type Failure = AdPerformanceReportFailure
type Outcome = BuildOutcome<Snapshot, Failure>

async function buildSnapshot({
  input,
  opening,
  adAccountId,
  readPlan,
}: {
  input: ParsedReportRangeInput
  opening: ReportOpening
  adAccountId: string
  readPlan: StoredReadPlan
}): Promise<Outcome> {
  const { sources, inboxScope } = opening
  const scope = createReadScope(
    { workspaceId: input.workspaceId, adAccountId },
    sources,
    createReportRequestScope(),
  )

  const listed = sources.accounts.find((account) => account.id === adAccountId)
  let account: { name: string | null; currency: string; timezoneName: string }
  if (listed) {
    account = {
      name: listed.name,
      currency: listed.currency,
      timezoneName: listed.timezone,
    }
  } else {
    const details = await readDetails(scope)
    if (details.status !== "ok") {
      return failed(failureOf(details))
    }
    account = {
      name: details.value.name ?? null,
      currency: details.value.currency,
      timezoneName: details.value.timezoneName,
    }
  }
  const timezone = resolveTimezone(account.timezoneName)

  const read = await readAdAccountPart(
    { input, inboxScope, readPlan },
    { scope, budget: createAdIdBudget(MAX_AGGREGATE_ROWS) },
  )
  if (read.status !== "ok") {
    return failed(failureOf(read))
  }
  const built = await buildReportRows({
    input,
    inboxScope,
    timezone,
    parts: [{ account: { id: adAccountId }, ...read.value }],
  })
  if ("failure" in built) {
    return failed(built.failure)
  }
  const { rows, bytes, unattributed, otherAds, quietAdIds } = built
  const { accountInsight, provenance } = read.value
  const insights = provenanceOfParts([provenance])

  return {
    kind: "snapshot",
    snapshot: {
      id: crypto.randomUUID(),
      builtAt: Date.now(),
      bytes,
      insights,
      ...(insights.reach.source === "unavailable"
        ? { freshForMs: PARTIAL_FRESH_MS }
        : {}),
      adAccount: {
        id: adAccountId,
        name: account.name,
        currency: account.currency,
        timezone,
      },
      currency: account.currency,
      timezone,
      totals: inboxScope
        ? totalsOfRows(rows)
        : metricsOf(accountInsight, conversationsOf(rows)),
      rows,
      unattributed,
      otherAds,
      quietAdIds,
    },
  }
}

function toReady(input: {
  snapshot: Snapshot
  request: ParsedAdPerformanceReportInput
  opening: ReportOpening
  staleFailure: UnavailableFailure | undefined
}): ReadyAdPerformanceReport {
  const { snapshot, request, opening } = input
  const page = queryRows(snapshot.rows, request)
  return {
    state: "ready",
    snapshotId: snapshot.id,
    adAccount: snapshot.adAccount,
    currency: snapshot.currency,
    timezone: snapshot.timezone,
    totals: snapshot.totals,
    rows: page.rows,
    page: request.page,
    perPage: request.perPage,
    totalCount: page.totalCount,
    pageCount: page.pageCount,
    unattributed: snapshot.unattributed,
    otherAds: snapshot.otherAds,
    sources: opening.sources.sources,
    insights: snapshot.insights,
    ...readyReportTail(snapshot, opening, input.staleFailure),
  }
}

/**
 * The snapshot of the report over `input`'s account scope, range, channel and
 * inboxes: one coalesced build per key (account scope, range, channel, inboxes,
 * fields version, sources fingerprint). The chart reads the same snapshot, so a
 * cold Overview costs one set of Meta reads.
 */
export async function serveAdReportSnapshot(
  input: ParsedReportRangeInput,
  opening: ReportOpening,
  snapshotId?: string,
): Promise<ServedReport<Snapshot>> {
  const { accountScope, inboxScope, sources } = opening
  const readPlan = await storedReadPlanOf({
    workspaceId: input.workspaceId,
    accountKeys: accountIdsOf(opening),
    range: input,
  })
  const keyHash = await reportKeyHash(
    "ad",
    input,
    opening,
    FIELDS_VERSION,
    readPlan.key,
  )
  return await serveCoalescedReport<Snapshot>({
    workspaceId: input.workspaceId,
    keyHash,
    snapshotId,
    build: async (hasStale) => {
      // The chart is built from this snapshot, so one view costs one build.
      if (!(await isBuildAllowed(input.workspaceId))) {
        return failed(BUILD_RATE_LIMITED)
      }
      if (accountScope.kind === "account") {
        return await buildSnapshot({
          input,
          opening,
          adAccountId: accountScope.adAccountId,
          readPlan,
        })
      }
      return await buildAggregateSnapshot({
        input,
        sources,
        inboxScope,
        group: accountScope,
        readPlan,
        hasStale,
      })
    },
  })
}

/**
 * The complete per-ad report of one ad account: one coalesced snapshot per key,
 * then the table's search, status filter, sort and page run on it. Every
 * non-ready outcome is a normal result; a transient failure serves the last
 * snapshot as stale with a warning when one exists.
 */
export function getAdPerformanceReport(
  raw: AdPerformanceReportInput,
): Promise<AdPerformanceReport> {
  const input = adPerformanceReportInputSchema.parse(raw)
  return guardReport(input.workspaceId, async () => {
    const opening = await openReport(input)
    if ("failure" in opening) {
      return opening.failure
    }
    const served = await serveAdReportSnapshot(input, opening, input.snapshotId)
    if ("failure" in served) {
      return served.failure
    }
    return toReady({
      snapshot: served.snapshot,
      request: input,
      opening,
      staleFailure: served.staleFailure,
    })
  })
}
